// SPDX-License-Identifier: MPL-2.0
use anyhow::{Context, Result, ensure};
use cyberrecord::{
    descriptor::proto_desc_to_file_descriptor_set,
    record::{ChunkInfo, RawMessage, read_chunk, read_record},
};
use prost_reflect::{DescriptorPool, DynamicMessage, MessageDescriptor, ReflectMessage, Value};
use serde_json::{Value as J, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs::File,
    io::{self, BufRead, Read, Seek, SeekFrom, Write},
    time::Instant,
};

#[cfg(windows)]
mod mapping;
#[cfg(windows)]
type Slot = mapping::Mapping;
#[cfg(not(windows))]
type Slot = File;

const BUDGET: usize = 128 * 1024 * 1024;
const MAX_PACKET: usize = 128 * 1024 * 1024;
struct Chunk {
    file: usize,
    info: ChunkInfo,
}
struct Entry {
    index: usize,
    rows: Vec<RawMessage>,
    bytes: usize,
}
struct Engine {
    files: Vec<File>,
    chunks: Vec<Chunk>,
    schemas: HashMap<String, MessageDescriptor>,
    cache: VecDeque<Entry>,
    bytes: usize,
    start: u64,
    end: u64,
    now: u64,
    until: u64,
    playing: bool,
    speed: f64,
    last: Instant,
    topics: HashSet<String>,
}

// JSON carries metadata and small fields. Large bytes stay in a contiguous binary tail.
// Dollar-prefixed keys are outside the protobuf field-name alphabet.
#[derive(Default)]
struct Packet(Vec<u8>);
impl Packet {
    fn blob(&mut self, bytes: &[u8]) -> Result<J> {
        let offset = self.0.len();
        ensure!(offset + bytes.len() <= MAX_PACKET, "binary batch too large");
        self.0.extend_from_slice(bytes);
        Ok(json!({"$bytes":[offset,bytes.len()]}))
    }
    fn object(&mut self, m: &DynamicMessage) -> Result<J> {
        let desc = m.descriptor();
        let is_time = matches!(
            desc.full_name(),
            "google.protobuf.Timestamp" | "google.protobuf.Duration"
        );
        let mut out = serde_json::Map::new();
        for f in desc.fields() {
            if f.containing_oneof().is_some() && !m.has_field(&f) {
                continue;
            }
            let val = if !m.has_field(&f)
                && !f.is_group()
                && !f.is_list()
                && !f.is_map()
                && matches!(f.kind(), prost_reflect::Kind::Message(_))
            {
                J::Null
            } else {
                self.value(&m.get_field(&f))?
            };
            out.insert(f.name().into(), val);
        }
        if is_time {
            let sec = out["seconds"]["$int"]
                .as_str()
                .context("missing seconds")?
                .parse::<i64>()?;
            ensure!(
                sec.unsigned_abs() <= 9_007_199_254_740_991,
                "unsafe timestamp"
            );
            return Ok(json!({"sec":sec,"nsec":out["nanos"]}));
        }
        Ok(J::Object(out))
    }
    fn value(&mut self, v: &Value) -> Result<J> {
        Ok(match v {
            Value::Bool(x) => json!(x),
            Value::I32(x) | Value::EnumNumber(x) => json!(x),
            Value::U32(x) => json!(x),
            Value::I64(x) => json!({"$int":x.to_string()}),
            Value::U64(x) => json!({"$int":x.to_string()}),
            Value::F32(x) => number(*x as f64),
            Value::F64(x) => number(*x),
            Value::String(x) => json!(x),
            Value::Bytes(x) => self.blob(x)?,
            Value::Message(x) => self.object(x)?,
            Value::List(xs) => J::Array(xs.iter().map(|x| self.value(x)).collect::<Result<_>>()?),
            Value::Map(xs) => {
                let mut items = Vec::new();
                for (k, v) in xs {
                    use prost_reflect::MapKey::*;
                    let key = match k {
                        Bool(x) => x.to_string(),
                        I32(x) => x.to_string(),
                        I64(x) => x.to_string(),
                        U32(x) => x.to_string(),
                        U64(x) => x.to_string(),
                        String(x) => x.clone(),
                    };
                    items.push(json!([key, self.value(v)?]));
                }
                json!({"$map":items})
            }
        })
    }
    fn send(self, value: J, slot: &mut Option<Slot>) -> Result<()> {
        self.write_packet(value, slot, &mut io::stdout().lock())
    }
    fn write_packet(self, value: J, slot: &mut Option<Slot>, out: &mut impl Write) -> Result<()> {
        let meta = serde_json::to_vec(&value)?;
        let len = 4 + meta.len() + self.0.len();
        ensure!(len <= MAX_PACKET, "packet too large");
        let write_body = |dst: &mut dyn Write| -> io::Result<()> {
            dst.write_all(&(meta.len() as u32).to_le_bytes())?;
            dst.write_all(&meta)?;
            dst.write_all(&self.0)
        };
        // One request at a time. The next command acknowledges that the reader
        // has finished copying the previous slot into its own IPC snapshot.
        if len >= 64 * 1024
            && let Some(file) = slot
        {
            #[cfg(windows)]
            let published = file.publish(len, write_body);
            #[cfg(not(windows))]
            let published = file.rewind().and_then(|_| write_body(file)).is_ok();
            if published {
                out.write_all(&((len as u32) | (1 << 31)).to_le_bytes())?;
                out.flush()?;
                return Ok(());
            }
            // A full tmpfs must not leave a partial packet visible.
            #[cfg(not(windows))]
            {
                let _ = file.set_len(0);
                *slot = None;
            }
        }
        out.write_all(&(len as u32).to_le_bytes())?;
        write_body(out)?;
        out.flush()?;
        Ok(())
    }
}
fn number(x: f64) -> J {
    if x.is_finite() {
        json!(x)
    } else {
        json!({"$float":x.to_string()})
    }
}
fn ns(j: &J) -> Option<u64> {
    j.as_str()?.parse().ok()
}
impl Engine {
    fn open(paths: impl Iterator<Item = String>, p: &mut Packet) -> Result<(Self, J)> {
        let mut files = vec![];
        let mut chunks = vec![];
        let mut schemas = HashMap::new();
        let mut channels = Vec::<J>::new();
        let mut warnings = vec![];
        for path in paths {
            let mut f = File::open(path)?;
            ensure!(f.metadata()?.is_file(), "Not a file");
            let r = read_record(&mut f)?;
            ensure!(r.header.compress == 0, "Compressed Record unsupported");
            warnings.extend(r.warnings);
            for ch in r.channels {
                let data = proto_desc_to_file_descriptor_set(&ch.proto_desc);
                let name = ch.message_type.trim_start_matches('.');
                let Some(desc) = DescriptorPool::decode(data.as_slice())
                    .ok()
                    .and_then(|d| d.get_message_by_name(name))
                else {
                    warnings.push(format!("Invalid descriptor: {}", ch.name));
                    continue;
                };
                if let Some(old) = channels.iter_mut().find(|x| x["name"] == ch.name) {
                    ensure!(
                        old["schemaName"] == name
                            && schemas
                                .get(&ch.name)
                                .is_some_and(|prev: &MessageDescriptor| prev.descriptor_proto()
                                    == desc.descriptor_proto()),
                        "Conflicting schema for {}",
                        ch.name
                    );
                    old["count"] = json!(
                        old["count"]
                            .as_u64()
                            .unwrap_or_default()
                            .saturating_add(ch.message_count)
                    );
                    continue;
                }
                channels.push(json!({"name":ch.name,"schemaName":name,"schema":p.blob(&data)?,"count":ch.message_count}));
                schemas.insert(ch.name, desc);
            }
            for mut info in r.chunks {
                ensure!(
                    info.body_size <= 256 * 1024 * 1024 && info.begin_time <= info.end_time,
                    "Invalid or oversized chunk"
                );
                // The pinned reader's recovery scan records payload offsets instead of section offsets.
                let mut header = [0; 16];
                if info.body_offset >= 16 {
                    f.seek(SeekFrom::Start(info.body_offset - 16))?;
                    f.read_exact(&mut header)?;
                    if header[..4] == 2u32.to_le_bytes()
                        && header[8..] == info.body_size.to_le_bytes()
                    {
                        info.body_offset -= 16;
                    }
                }
                chunks.push(Chunk {
                    file: files.len(),
                    info,
                });
            }
            files.push(f);
        }
        ensure!(!schemas.is_empty(), "No usable protobuf descriptors");
        chunks.sort_by_key(|c| c.info.begin_time);
        let start = chunks
            .first()
            .context("No readable chunks")?
            .info
            .begin_time;
        let end = chunks
            .iter()
            .map(|c| c.info.end_time)
            .max()
            .unwrap_or(start);
        Ok((
            Self {
                files,
                chunks,
                schemas,
                cache: VecDeque::new(),
                bytes: 0,
                start,
                end,
                now: start,
                until: end,
                playing: false,
                speed: 1.,
                last: Instant::now(),
                topics: HashSet::new(),
            },
            json!({"start":start.to_string(),"end":end.to_string(),"channels":channels,"warnings":warnings}),
        ))
    }
    fn fetch(&mut self, i: usize) -> Result<()> {
        if let Some(k) = self.cache.iter().position(|v| v.index == i) {
            let row = self.cache.remove(k).unwrap();
            self.cache.push_front(row);
            return Ok(());
        }
        let c = &self.chunks[i];
        let rows = read_chunk(&mut self.files[c.file], &c.info)?;
        let bytes = rows
            .iter()
            .map(|m| m.data.capacity() + m.channel_name.capacity())
            .sum::<usize>()
            + rows.capacity() * std::mem::size_of::<RawMessage>();
        while self.bytes + bytes > BUDGET && !self.cache.is_empty() {
            self.bytes -= self.cache.pop_back().unwrap().bytes;
        }
        self.bytes += bytes;
        self.cache.push_front(Entry {
            index: i,
            bytes,
            rows,
        });
        Ok(())
    }
    fn query(
        &mut self,
        lo: u64,
        hi: u64,
        names: &HashSet<String>,
        back: bool,
        raw: bool,
        p: &mut Packet,
    ) -> Result<Vec<J>> {
        if names.is_empty() {
            return Ok(vec![]);
        }
        let mut idx: Vec<_> = self
            .chunks
            .iter()
            .enumerate()
            .filter(|(_, c)| c.info.begin_time <= hi && c.info.end_time >= lo)
            .map(|(i, _)| i)
            .collect();
        if back {
            idx.sort_by_key(|i| std::cmp::Reverse(self.chunks[*i].info.end_time));
        }
        let mut latest = HashMap::new();
        let mut rows = vec![];
        let mut size = 0;
        for i in idx {
            if back
                && latest.len() == names.len()
                && latest
                    .values()
                    .all(|m: &RawMessage| m.time >= self.chunks[i].info.end_time)
            {
                break;
            }
            self.fetch(i)?;
            for m in &self.cache[0].rows {
                if m.time < lo
                    || m.time > hi
                    || !names.contains(&m.channel_name)
                    || !self.schemas.contains_key(&m.channel_name)
                {
                    continue;
                }
                if back {
                    if latest.get(&m.channel_name).is_none_or(|x| m.time >= x.time) {
                        latest.insert(m.channel_name.clone(), m.clone());
                    }
                } else {
                    size += m.data.len();
                    ensure!(size <= MAX_PACKET, "Too many messages per tick");
                    rows.push(m.clone());
                }
            }
        }
        rows.extend(latest.into_values());
        rows.sort_by_key(|m| m.time);
        let mut output = vec![];
        for m in rows {
            if raw {
                output.push(json!({"topic":m.channel_name,"time":m.time.to_string(),"size":m.data.len(),"message":p.blob(&m.data)?}));
                continue;
            }
            let desc = self.schemas[&m.channel_name].clone();
            let msg = DynamicMessage::decode(desc, m.data.as_slice())
                .with_context(|| format!("Invalid payload on {}", m.channel_name))?;
            output.push(json!({"topic":m.channel_name,"time":m.time.to_string(),"size":m.data.len(),"message":p.object(&msg)?}));
        }
        Ok(output)
    }
    fn request(&mut self, cmd: J, p: &mut Packet) -> Result<J> {
        let names = cmd["topics"].as_array().map(|a| {
            a.iter()
                .filter_map(|s| s.as_str().map(String::from))
                .collect::<HashSet<_>>()
        });
        if cmd["op"] == "range" || cmd["op"] == "backfill" {
            let hi = ns(&cmd["end"]).context("end required")?;
            let messages = self.query(
                ns(&cmd["start"]).unwrap_or(0),
                hi,
                &names.unwrap_or_default(),
                cmd["op"] == "backfill",
                cmd["format"] == "protobuf",
                p,
            )?;
            return Ok(json!({"messages":messages}));
        }
        let mut reset = names.is_some();
        if let Some(n) = names {
            self.topics = n;
        }
        if let Some(s) = cmd["speed"].as_f64() {
            ensure!(s > 0. && s.is_finite(), "Invalid speed");
            self.speed = s;
        }
        if let Some(t) = ns(&cmd["seek"]) {
            self.now = t.clamp(self.start, self.end);
            self.until = self.end;
            reset = true;
        }
        if let Some(b) = cmd["playing"].as_bool() {
            self.playing = b;
            self.until = ns(&cmd["until"])
                .unwrap_or(self.end)
                .clamp(self.now, self.end);
            if b && self.now == self.end {
                self.now = self.start;
                reset = true;
            }
            self.last = Instant::now();
        }
        let old = self.now;
        if self.playing && !reset {
            let step =
                (self.last.elapsed().as_secs_f64() * 1e9 * self.speed).min(100_000_000.) as u64;
            self.now = self.now.saturating_add(step).min(self.until);
        }
        self.last = Instant::now();
        if self.now >= self.until {
            self.playing = false;
        }
        let messages = if reset || self.now > old {
            self.query(
                if reset { 0 } else { old + 1 },
                self.now,
                &self.topics.clone(),
                reset,
                false,
                p,
            )?
        } else {
            vec![]
        };
        let ranges: Vec<_> = self
            .cache
            .iter()
            .map(|e| {
                let c = &self.chunks[e.index].info;
                [c.begin_time.to_string(), c.end_time.to_string()]
            })
            .collect();
        Ok(
            json!({"messages":messages,"time":self.now.to_string(),"speed":self.speed,"playing":self.playing,"bytes":self.bytes,"ranges":ranges}),
        )
    }
    fn prefetch(&mut self) {
        if self.topics.is_empty() {
            return;
        }
        let i = self
            .chunks
            .partition_point(|c| c.info.begin_time <= self.now);
        if let Some(c) = self.chunks.get(i)
            && c.info.body_size as usize + self.bytes <= BUDGET
            && !self.cache.iter().any(|e| e.index == i)
        {
            let _ = self.fetch(i);
        }
    }
}
fn run() -> Result<()> {
    let mut p = Packet::default();
    let (mut engine, init) = Engine::open(std::env::args().skip(1), &mut p)?;
    #[cfg(windows)]
    let mut slot = std::env::var("LICHTBLICK_RECORD_SLOT")
        .ok()
        .and_then(|s| Slot::create(&s));
    #[cfg(not(windows))]
    let mut slot = if cfg!(target_os = "linux")
        && std::env::var("LICHTBLICK_RECORD_SLOT").as_deref() == Ok("v1")
    {
        File::options().write(true).open("/proc/self/fd/3").ok()
    } else {
        None
    };
    p.send(init, &mut slot)?;
    for line in io::stdin().lock().lines() {
        let mut p = Packet::default();
        let cmd: J = serde_json::from_str(&line?)?;
        let history = cmd["op"] == "range" || cmd["op"] == "backfill";
        match engine.request(cmd, &mut p) {
            Ok(reply) => p.send(reply, &mut slot)?,
            Err(err) if history => {
                Packet::default().send(json!({"error":format!("{err:#}")}), &mut slot)?
            }
            Err(err) => return Err(err),
        }
        if !history {
            engine.prefetch();
        }
    }
    Ok(())
}
fn main() {
    if let Err(err) = run() {
        let _ = Packet::default().send(json!({"error":format!("{err:#}")}), &mut None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn open() -> Engine {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/suite-base/src/players/IterablePlayer/Record/demo.record"
        );
        let (engine, header) =
            Engine::open([file.into()].into_iter(), &mut Packet::default()).unwrap();
        assert_eq!(header["channels"].as_array().unwrap().len(), 2);
        assert!(engine.cache.is_empty());
        engine
    }
    fn send(e: &mut Engine, cmd: J) -> J {
        e.request(cmd, &mut Packet::default()).unwrap()
    }
    #[test]
    #[cfg(target_os = "linux")]
    fn slot_header_and_write_failure_fallback() {
        let payload = vec![7; 65536];
        let mut pipe = vec![];
        Packet(payload.clone())
            .write_packet(json!({}), &mut None, &mut pipe)
            .unwrap();
        let mut slot = Some(File::options().write(true).open("/dev/null").unwrap());
        let mut header = vec![];
        Packet(payload.clone())
            .write_packet(json!({}), &mut slot, &mut header)
            .unwrap();
        assert_eq!(
            u32::from_le_bytes(header.try_into().unwrap()),
            (pipe.len() as u32 - 4) | (1 << 31)
        );
        let mut full = Some(File::options().write(true).open("/dev/full").unwrap());
        let mut fallback = vec![];
        Packet(payload)
            .write_packet(json!({}), &mut full, &mut fallback)
            .unwrap();
        assert!(full.is_none());
        assert_eq!(pipe, fallback);
    }
    #[test]
    fn raw_history_preserves_wire_bytes_and_cursor() {
        let mut e = open();
        let mut packet = Packet::default();
        let reply = e.request(json!({"op":"range","format":"protobuf","topics":["/demo/point"],"end":e.start.to_string()}), &mut packet).unwrap();
        let original = e.cache[0]
            .rows
            .iter()
            .find(|r| r.channel_name == "/demo/point")
            .unwrap();
        assert_eq!(packet.0, original.data);
        assert_eq!(
            reply["messages"][0]["message"]["$bytes"],
            json!([0, original.data.len()])
        );
        assert_eq!(e.now, e.start);
    }
    #[test]
    fn subscription_seek_and_history_are_independent() {
        let mut e = open();
        let start = e.start;
        let end = e.end;
        let r = send(&mut e, json!({"topics":["/demo/point"]}));
        assert_eq!(r["messages"][0]["message"]["label"], "point-0");
        assert_eq!(e.cache.len(), 1);
        e.prefetch();
        assert_eq!(e.cache.len(), 2);
        let r = send(
            &mut e,
            json!({"topics":["/demo/point","/demo/status"],"seek":(start+500_000_000).to_string()}),
        );
        assert_eq!(r["messages"][0]["message"]["count"]["$int"], "4");
        assert_eq!(r["messages"][1]["message"]["label"], "point-5");
        let r = send(
            &mut e,
            json!({"op":"range","start":start.to_string(),"end":end.to_string(),"topics":["/demo/status"]}),
        );
        assert_eq!(r["messages"].as_array().unwrap().len(), 15);
        assert_eq!(e.now, start + 500_000_000);
        let r = send(&mut e, json!({"seek":start.to_string()}));
        assert_eq!(r["messages"].as_array().unwrap().len(), 1);
        assert!(e.bytes <= BUDGET);
    }
    #[test]
    fn clock_stops_at_target_and_restarts() {
        let mut e = open();
        let target = e.start + 50_000_000;
        send(
            &mut e,
            json!({"playing":true,"speed":2,"until":target.to_string()}),
        );
        e.last = Instant::now() - std::time::Duration::from_secs(1);
        send(&mut e, json!({}));
        assert!(!e.playing);
        assert_eq!(e.now, target);
        send(&mut e, json!({"seek":u64::MAX.to_string()}));
        assert_eq!(e.now, e.end);
        send(&mut e, json!({"playing":true}));
        assert_eq!(e.now, e.start);
        send(&mut e, json!({"playing":false}));
        assert!(!e.playing);
    }
    #[test]
    fn wire_preserves_integer_precision_and_binary() {
        let mut p = Packet::default();
        assert_eq!(
            p.value(&Value::U64(u64::MAX)).unwrap()["$int"],
            u64::MAX.to_string()
        );
        assert_eq!(p.blob(&[0, 255, 1]).unwrap()["$bytes"], json!([0, 3]));
        assert_eq!(p.0, [0, 255, 1]);
    }
}
