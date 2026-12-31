// SPDX-License-Identifier: MPL-2.0
// Drive the real native session with a bounded artificial listener/bridge cost.
module.exports = async function pacing(page) {
  for (const [copies, requestMs, listenerMs] of [
    [1, 0, 0],
    [256, 0, 0],
    [1, 40, 60],
  ]) {
    console.log(
      await page.evaluate(
        async ({ copies, requestMs, listenerMs }) => {
          const file = document.querySelector("#test-native").files[0];
          const bridge = window.desktopMedia;
          const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
          const now = () => performance.now();
          const samples = [],
            request = [],
            deliveries = [],
            listener = [],
            gaps = [];
          window.lichtblickRecordTimings = samples;
          let busy = false,
            overlap = 0,
            count = 0,
            start,
            last;
          const player = new window.TestPlayer.NativePlayer(Array(copies).fill(file), {
            ...bridge,
            requestPlayback: async (...args) => {
              if (busy) {
                overlap++;
              }
              const a = now();
              const response = await bridge.requestPlayback(...args);
              if (requestMs) {
                await wait(requestMs);
              }
              request.push(now() - a);
              return response;
            },
          });
          try {
            return await new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("Pacing timeout")), 15000);
              player.setSubscriptions([{ topic: "/demo/status" }]);
              player.setListener(async (state) => {
                if (state.presence === "ERROR") {
                  reject(new Error(JSON.stringify(state.alerts)));
                  return;
                }
                if (!state.activeData) {
                  return;
                }
                if (busy) {
                  reject(new Error("Concurrent listeners"));
                  return;
                }
                const a = now(),
                  data = state.activeData;
                if (start == null) {
                  start = a;
                  last = a;
                  player.startPlayback();
                  return;
                }
                gaps.push(a - last);
                last = a;
                deliveries.push(data.messages.length);
                for (const event of data.messages) {
                  // The fixture resets its counter at each five-message chunk.
                  const index = Math.floor(count / copies);
                  const elapsed =
                    (event.receiveTime.sec - data.startTime.sec) * 1e9 +
                    event.receiveTime.nsec -
                    data.startTime.nsec;
                  if (
                    event.message.count !== BigInt(index % 5) ||
                    elapsed !== 10000000 + index * 100000000
                  ) {
                    reject(new Error("Unexpected status sequence at " + count));
                    return;
                  }
                  count++;
                }
                if (!data.isPlaying) {
                  clearTimeout(timer);
                  const p95 = (values) =>
                    values.sort((x, y) => x - y)[Math.floor(values.length * 0.95)]?.toFixed(1);
                  const duration =
                    (data.endTime.sec - data.startTime.sec) * 1000 +
                    (data.endTime.nsec - data.startTime.nsec) / 1e6;
                  if (listenerMs && !overlap) {
                    reject(new Error("No read overlapped delivery"));
                    return;
                  }
                  if (count !== copies * 15) {
                    reject(new Error("Expected " + copies * 15 + " messages, got " + count));
                    return;
                  }
                  resolve({
                    copies,
                    requestMs,
                    listenerMs,
                    count,
                    overlap,
                    ticks: deliveries.length,
                    speed: (duration / (a - start)).toFixed(3),
                    gapP95: p95(gaps),
                    unpackP95: p95(samples.map((s) => s.unpack)),
                    waitP95: p95(samples.map((s) => s.wait)),
                    requestP95: p95(request),
                    listenerP95: p95(listener),
                  });
                  return;
                }
                busy = true;
                if (listenerMs) {
                  await wait(listenerMs);
                }
                busy = false;
                listener.push(now() - a);
              });
            });
          } finally {
            player.close();
            delete window.lichtblickRecordTimings;
          }
        },
        { copies, requestMs, listenerMs },
      ),
    );
  }
};
