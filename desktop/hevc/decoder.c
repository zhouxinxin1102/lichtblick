// SPDX-License-Identifier: MPL-2.0
// One Annex B access unit per request. Both headers are little endian.
// Only the existing low-delay (I/P) renderer path is supported.
#include <libavcodec/avcodec.h>
#include <libavutil/intreadwrite.h>
#include <libswscale/swscale.h>
#include <libavutil/time.h>
#include <libavutil/cpu.h>
#include <libavutil/hwcontext.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

typedef struct {
  const char *name;
  enum AVHWDeviceType device;
  enum AVPixelFormat format;
} Backend;

static const Backend backends[] = {
  {"nvdec", AV_HWDEVICE_TYPE_CUDA, AV_PIX_FMT_CUDA},
  {"vaapi", AV_HWDEVICE_TYPE_VAAPI, AV_PIX_FMT_VAAPI},
  {"cpu", AV_HWDEVICE_TYPE_NONE, AV_PIX_FMT_NONE},
};

static enum AVPixelFormat choose_format(AVCodecContext *ctx, const enum AVPixelFormat *formats) {
  const Backend *backend = ctx->opaque;
  for (; *formats != AV_PIX_FMT_NONE; ++formats) {
    if (*formats == backend->format) return *formats;
  }
  return AV_PIX_FMT_NONE;
}

static AVCodecContext *open_backend(const AVCodec *codec, const Backend *backend) {
  AVCodecContext *ctx = avcodec_alloc_context3(codec);
  if (!ctx) return NULL;
  ctx->thread_count = 1;
  ctx->max_pixels = 4096 * 2304;
  ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;
  ctx->err_recognition = AV_EF_EXPLODE;
  if (backend->device != AV_HWDEVICE_TYPE_NONE) {
    ctx->opaque = (void *)backend;
    ctx->get_format = choose_format;
    if (av_hwdevice_ctx_create(&ctx->hw_device_ctx, backend->device, NULL, NULL, 0) < 0)
      goto fail;
  }
  if (avcodec_open2(ctx, codec, NULL) >= 0) return ctx;
fail:
  avcodec_free_context(&ctx);
  return NULL;
}

static int decode(AVCodecContext *ctx, const AVPacket *pkt, AVFrame *frame, AVFrame *surface) {
  AVFrame *output = ctx->hw_device_ctx ? surface : frame;
  if (avcodec_send_packet(ctx, pkt) < 0 || avcodec_receive_frame(ctx, output) < 0 ||
      output->pts != pkt->pts || (output == surface && output->decode_error_flags)) return -1;
  if (output == surface) {
    if (!surface->hw_frames_ctx || av_hwframe_transfer_data(frame, surface, 0) < 0) return -1;
    av_frame_unref(surface);
  }
  return 0;
}

int main(void) {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  const AVCodec *codec = avcodec_find_decoder(AV_CODEC_ID_HEVC);
  const char *mode = getenv("LICHTBLICK_HEVC_BACKEND");
  if (!mode) mode = "cpu";
  AVCodecContext *ctx = NULL;
  AVFrame *surface = av_frame_alloc();
  AVFrame *frame = av_frame_alloc();
  AVPacket *pkt = av_packet_alloc();
  struct SwsContext *scale = NULL;
  if (!codec || !surface || !frame || !pkt) return 1;
  uint8_t header[8];
  int64_t serial = 0;
  const int profile = getenv("LICHTBLICK_HEVC_PROFILE") != NULL;
  int64_t decode_us = 0, convert_us = 0;
  while (fread(header, 1, 4, stdin) == 4) {
    unsigned size = AV_RL32(header);
    if (!size || size > 16 * 1024 * 1024 || av_new_packet(pkt, size) < 0 ||
        fread(pkt->data, 1, size, stdin) != size) return 3;
    pkt->pts = ++serial;
    const int timed = profile && serial > 10;
    const int64_t start = timed ? av_gettime_relative() : 0;
    if (!ctx) {
      // Retry the same initial access unit before publishing any output.
      for (const Backend *backend = backends; ; ++backend) {
        const int cpu = backend->device == AV_HWDEVICE_TYPE_NONE;
        if (!cpu && strcmp(mode, "auto") && strcmp(mode, backend->name)) continue;
        ctx = open_backend(codec, backend);
        if (ctx && decode(ctx, pkt, frame, surface) == 0) {
          if (profile) fprintf(stderr, "HEVC backend=%s\n", backend->name);
          break;
        }
        av_frame_unref(surface);
        av_frame_unref(frame);
        avcodec_free_context(&ctx);
        if (cpu) return 5;
      }
    } else if (decode(ctx, pkt, frame, surface) < 0) {
      // A predicted frame cannot start a new decoder without its references.
      return 5;
    }
    av_packet_unref(pkt);
    const int64_t decoded = timed ? av_gettime_relative() : 0;
    int w = frame->width, h = frame->height;
    if (w <= 0 || h <= 0 || w > 4096 || h > 2304) return 6;
#ifdef __x86_64__
    // SIMD YUV-to-RGBA rounding differs from the original portable build.
    // CPU flags are process-wide. This helper owns one single-threaded decoder.
    int flags = av_get_cpu_flags();
    av_force_cpu_flags(0);
#endif
    scale = sws_getCachedContext(scale, w, h, frame->format, w, h, AV_PIX_FMT_RGBA,
                                SWS_BILINEAR, NULL, NULL, NULL);
#ifdef __x86_64__
    av_force_cpu_flags(flags);
#endif
    uint8_t *pixels[4] = {av_malloc(w * h * 4 + 64), NULL, NULL, NULL};
    int stride[4] = {w * 4, 0, 0, 0};
    if (!scale || !pixels[0] || sws_scale(scale, (const uint8_t *const *)frame->data,
        frame->linesize, 0, h, pixels, stride) != h) return 7;
    if (timed) {
      decode_us += decoded - start;
      convert_us += av_gettime_relative() - decoded;
    }
    AV_WL32(header, w);
    AV_WL32(header + 4, h);
    if (fwrite(header, 1, 8, stdout) != 8 ||
        fwrite(pixels[0], 4, w * h, stdout) != (size_t)w * h || fflush(stdout)) return 8;
    av_free(pixels[0]);
    av_frame_unref(frame);
  }
  if (profile && serial > 10) {
    double divisor = (serial - 10) * 1000.0;
    fprintf(stderr, "Mean ms: decode=%.3f convert=%.3f\n", decode_us / divisor, convert_us / divisor);
  }
  sws_freeContext(scale);
  av_packet_free(&pkt);
  av_frame_free(&surface);
  av_frame_free(&frame);
  avcodec_free_context(&ctx);
  return 0;
}
