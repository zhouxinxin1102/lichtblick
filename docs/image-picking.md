# Image annotation picking

## Synthetic recording

Run the following from the repository root after installing dependencies. It writes a local two-frame MCAP with a gray camera image. The second frame clears the annotations.

```sh
node --input-type=commonjs <<'JS'
const { McapWriter } = require("@mcap/core");
const schemas = require("@foxglove/schemas/jsonschema");
const bytes = value => Buffer.from(JSON.stringify(value));
async function record() {
  const chunks = [];
  let size = 0n;
  const writer = new McapWriter({ writable: {
    position: () => size,
    async write(data) { chunks.push(Buffer.from(data)); size += BigInt(data.length); }
  }});
  await writer.start({ profile: "", library: "image-picking" });
  async function channel(topic, type) {
    const schemaId = await writer.registerSchema({
      name: schemas[type].title, encoding: "jsonschema", data: bytes(schemas[type])
    });
    return await writer.registerChannel({ topic, schemaId, messageEncoding: "json", metadata: new Map() });
  }
  const camera = await channel("/camera", "RawImage");
  const annotations = await channel("/annotations", "ImageAnnotations");
  for (const sec of [1, 6]) {
    const timestamp = { sec, nsec: 0 };
    const time = BigInt(sec) * 1000000000n;
    const send = (channelId, data) => writer.addMessage({
      channelId, sequence: sec, logTime: time, publishTime: time, data: bytes(data)
    });
    await send(camera, { timestamp, frame_id: "camera", width: 640, height: 360,
      encoding: "mono8", step: 640, data: Buffer.alloc(640 * 360, 80).toString("base64") });
    const base = { timestamp, thickness: 1, outline_color: { r: 1, g: 1, b: 0, a: 1 },
      fill_color: { r: 0, g: 0, b: 0, a: 0 } };
    const line = (type, ...coords) => ({ ...base, type, outline_colors: [],
      points: coords.map(([x, y]) => ({ x, y })) });
    const box = (x,y,w,h) => line(2,[x,y],[x+w,y],[x+w,y+h],[x,y+h]);
    const points = [box(40,40,140,110), box(45,45,130,100), box(220,40,120,110),
      {...box(220,40,120,110), thickness: 2}, line(3,[40,200],[180,320],[220,240]),
      line(4,[40,320],[180,200]), line(2,[300,200],[380,320],[260,300]),
      {...box(420,200,140,110), fill_color:{r:0,g:1,b:0,a:0.3}}];
    const circles = [{ ...base, position: { x: 490, y: 95 }, diameter: 100 }];
    await send(annotations, { points: sec === 1 ? points : [], circles: sec === 1 ? circles : [], texts: [] });
  }
  await writer.end();
  require("node:fs").writeFileSync("image-picking.mcap", Buffer.concat(chunks));
}
record().catch(error => { console.error(error); process.exitCode = 1; });
JS
```

## Web and Desktop checks

1. Open the recording in each client. Pause on the first frame, add an Image panel, select `/camera`, enable `/annotations` and open the object inspection tool.
2. Move the pointer near the triangle, circle and open lines. No hover popup should appear. Click to check annotation details. Try 5 and 9 CSS pixels from a thin edge at 100% zoom. Only the closer point should hit. The filled rectangle should select at its center.
3. At the top left, click each nested outline and check that the direct hit comes first. At the top center, select both coincident boxes in turn and check thickness 1 and 2. Repeat at the crossing. Ties follow render order, with up to ten candidates. Selecting an image annotation keeps the camera image and all other annotations visible without a full-screen dimming overlay.
4. Repeat at 50% and 200% zoom, after panning and resizing, and at DPR 1 and 2. Compare the visible lines with inspection disabled. Check that the tolerance stays near six CSS pixels beyond each edge.
5. Hide the topic, seek to the second frame, then switch recordings. Check that old candidates and details disappear and the former positions no longer select objects.

## Verification

Headless Chromium with SwiftShader exercised the actual Picker and line annotation renderer using a synthetic orthographic camera. All 30 combinations of DPR 1/2, scale 0.5/1/2 and polygon, line strip, line list, circle or filled polygon passed. The canvas resized with scale. Hollow shapes hit at 5 CSS pixels from the centerline and missed at 9 and at the center. The filled polygon retained interior hits. This component test did not exercise the complete Web or Electron clients.
