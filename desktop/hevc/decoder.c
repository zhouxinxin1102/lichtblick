// SPDX-License-Identifier: MPL-2.0
// One Annex B access unit per request. Both headers are little endian.
// Only the existing low-delay (I/P) renderer path is supported.
#include <libavcodec/avcodec.h>
#include <libavutil/intreadwrite.h>
#include <libswscale/swscale.h>
#include <stdio.h>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

int main(void) {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  const AVCodec *codec = avcodec_find_decoder(AV_CODEC_ID_HEVC);
  AVCodecContext *ctx = avcodec_alloc_context3(codec);
  AVFrame *frame = av_frame_alloc();
  AVPacket *pkt = av_packet_alloc();
  struct SwsContext *scale = NULL;
  if (!codec || !ctx || !frame || !pkt) return 1;
  ctx->thread_count = 1;
  ctx->max_pixels = 4096 * 2304;
  ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;
  ctx->err_recognition = AV_EF_EXPLODE;
  if (avcodec_open2(ctx, codec, NULL) < 0) return 2;
  uint8_t header[8];
  int64_t serial = 0;
  while (fread(header, 1, 4, stdin) == 4) {
    unsigned size = AV_RL32(header);
    if (!size || size > 16 * 1024 * 1024 || av_new_packet(pkt, size) < 0 ||
        fread(pkt->data, 1, size, stdin) != size) return 3;
    pkt->pts = ++serial;
    if (avcodec_send_packet(ctx, pkt) < 0) return 4;
    av_packet_unref(pkt);
    if (avcodec_receive_frame(ctx, frame) < 0 || frame->pts != serial) return 5;
    int w = frame->width, h = frame->height;
    if (w <= 0 || h <= 0 || w > 4096 || h > 2304) return 6;
    scale = sws_getCachedContext(scale, w, h, frame->format, w, h, AV_PIX_FMT_RGBA,
                                SWS_BILINEAR, NULL, NULL, NULL);
    uint8_t *pixels[4] = {av_malloc(w * h * 4 + 64), NULL, NULL, NULL};
    int stride[4] = {w * 4, 0, 0, 0};
    if (!scale || !pixels[0] || sws_scale(scale, (const uint8_t *const *)frame->data,
        frame->linesize, 0, h, pixels, stride) != h) return 7;
    AV_WL32(header, w);
    AV_WL32(header + 4, h);
    if (fwrite(header, 1, 8, stdout) != 8 ||
        fwrite(pixels[0], 4, w * h, stdout) != (size_t)w * h || fflush(stdout)) return 8;
    av_free(pixels[0]);
    av_frame_unref(frame);
  }
  sws_freeContext(scale);
  av_packet_free(&pkt);
  av_frame_free(&frame);
  avcodec_free_context(&ctx);
  return 0;
}
