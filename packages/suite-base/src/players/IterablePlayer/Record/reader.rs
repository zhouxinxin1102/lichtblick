// SPDX-License-Identifier: MPL-2.0
//! Synchronous imports run only in the file worker. No host pointer survives a callback.
mod descriptor;
mod protobuf;
#[allow(dead_code)]
mod record;
#[allow(dead_code)]
mod timeline;
use timeline::{TimestampRules, TimestampRule, ScalarEncoding, TimeUnit, TimeAxis, MissingTime, TimelineIndex};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::{self, Read, Seek, SeekFrom};

thread_local! {
    static TOPIC_IDS: RefCell<HashMap<String, u32>> = RefCell::new(HashMap::new());
}

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn read_at(offset: u64, dst: *mut u8, len: usize) -> usize;
    fn channel(
        name: *const u8,
        len: usize,
        ty: *const u8,
        ty_len: usize,
        schema: *const u8,
        bytes: usize,
        count: u64,
        counts_known: bool,
    );
    fn chunk(offset: u64, size: u64, start: u64, end: u64, lazy: bool);
    fn message(name: *const u8, len: usize, time: u64, data: *const u8, bytes: usize);
    fn config_len() -> usize;
    fn read_config(dst: *mut u8, len: usize);
    fn locator(name: *const u8, len: usize, time: u64, offset: u64, size: usize, published: u64, has_published: bool);
    fn chunk_locators(
        count: usize,
        times: *const u64,
        offsets: *const u64,
        lengths: *const u32,
        topic_ids: *const u32,
    );
    fn warning(text: *const u8, size: usize);
}

struct File {
    pos: u64,
    size: u64,
}

impl Seek for File {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        self.pos = match to {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::End(n) => self.size.checked_add_signed(n),
            SeekFrom::Current(n) => self.pos.checked_add_signed(n),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.pos)
    }
}

impl Read for File {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = unsafe { read_at(self.pos, buf.as_mut_ptr(), buf.len()) };
        self.pos += n as u64;
        Ok(n)
    }
}

fn report(text: &str) {
    unsafe { warning(text.as_ptr(), text.len()) }
}

#[unsafe(no_mangle)]
pub fn index(size: u64) -> bool {
    let info = match record::read_record_metadata(&mut File { pos: 0, size }) {
        Ok(info) => info,
        Err(e) => {
            report(&e.to_string());
            return false;
        }
    };
    if info.header.compress != 0 {
        report("Compressed Cyber Record is unsupported");
        return false;
    }
    for w in info.warnings {
        report(&w);
    }
    let counts_known = info.channel_counts_complete;
    TOPIC_IDS.with(|map| {
        let mut map = map.borrow_mut();
        map.clear();
        for (idx, c) in info.channels.iter().enumerate() {
            map.insert(c.name.clone(), idx as u32);
        }
    });
    for c in info.channels {
        let schema = descriptor::proto_desc_to_file_descriptor_set(&c.proto_desc);
        unsafe {
            channel(
                c.name.as_ptr(),
                c.name.len(),
                c.message_type.as_ptr(),
                c.message_type.len(),
                schema.as_ptr(),
                schema.len(),
                c.message_count,
                counts_known,
            );
        }
    }
    for c in info.chunks {
        unsafe {
            chunk(if c.body_offset == 0 { c.header_offset } else { c.body_offset + 16 }, c.body_size, c.begin_time, c.end_time, c.body_offset == 0);
        }
    }
    true
}

#[unsafe(no_mangle)]
pub fn load(offset: u64, size: usize) -> bool {
    let mut payload = vec![0; size];
    if unsafe { read_at(offset, payload.as_mut_ptr(), size) } != size {
        return false;
    }
    record::decode_chunk_body(&payload, |name, time, data| unsafe {
        message(name.as_ptr(), name.len(), time, data.as_ptr(), data.len())
    })
    .is_ok()
}

struct WindowReader {
    buf: Vec<u8>,
    buf_start: u64,
    buf_len: usize,
    limit: u64,
}

impl WindowReader {
    const WINDOW: usize = 128 * 1024;

    fn new(limit: u64) -> Self {
        Self {
            buf: vec![0u8; Self::WINDOW],
            buf_start: 0,
            buf_len: 0,
            limit,
        }
    }

    fn ensure(&mut self, pos: u64, needed: usize) -> bool {
        if pos >= self.buf_start && pos.saturating_add(needed as u64) <= self.buf_start + self.buf_len as u64 {
            return true;
        }
        if pos >= self.limit {
            return false;
        }
        let avail = (self.limit - pos) as usize;
        let to_read = avail.min(self.buf.len().max(needed));
        if to_read < needed {
            return false;
        }
        if to_read > self.buf.len() {
            self.buf.resize(to_read, 0);
        }
        let n = unsafe { read_at(pos, self.buf.as_mut_ptr(), to_read) };
        if n < needed {
            return false;
        }
        self.buf_start = pos;
        self.buf_len = n;
        true
    }

    fn read_byte(&mut self, pos: u64) -> Option<u8> {
        if !self.ensure(pos, 1) {
            return None;
        }
        Some(self.buf[(pos - self.buf_start) as usize])
    }

    fn read_varint(&mut self, mut pos: u64, limit: u64) -> Option<(u64, u64)> {
        let mut value = 0u64;
        let mut shift = 0u32;
        while shift < 70 {
            if pos >= limit {
                return None;
            }
            let b = self.read_byte(pos)?;
            pos += 1;
            if shift == 63 && b > 1 {
                return None;
            }
            value |= ((b & 0x7f) as u64) << shift;
            if (b & 0x80) == 0 {
                return Some((value, pos));
            }
            shift += 7;
        }
        None
    }

    fn read_bytes(&mut self, pos: u64, len: usize, limit: u64) -> Option<Vec<u8>> {
        if pos.checked_add(len as u64)? > limit {
            return None;
        }
        if pos >= self.buf_start && pos + len as u64 <= self.buf_start + self.buf_len as u64 {
            let start = (pos - self.buf_start) as usize;
            return Some(self.buf[start..start + len].to_vec());
        }
        let mut out = vec![0u8; len];
        if unsafe { read_at(pos, out.as_mut_ptr(), len) } != len {
            return None;
        }
        Some(out)
    }

    fn skip_field(&mut self, pos: u64, wire: u64, limit: u64) -> Option<u64> {
        match wire {
            0 => self.read_varint(pos, limit).map(|(_, next)| next),
            1 => pos.checked_add(8).filter(|&n| n <= limit),
            2 => {
                let (len, after_len) = self.read_varint(pos, limit)?;
                after_len.checked_add(len).filter(|&n| n <= limit)
            }
            5 => pos.checked_add(4).filter(|&n| n <= limit),
            _ => None,
        }
    }
}

#[unsafe(no_mangle)]
pub fn locators(chunk_offset: u64, chunk_size: usize) -> bool {
    let Some(chunk_end) = chunk_offset.checked_add(chunk_size as u64) else {
        return false;
    };
    let mut reader = WindowReader::new(chunk_end);
    let mut entries: Vec<(u64, u64, u32, u32)> = Vec::new();
    let mut pos = chunk_offset;

    let ok = TOPIC_IDS.with(|topic_map| {
        let map = topic_map.borrow();
        while pos < chunk_end {
            let Some((tag, after_tag)) = reader.read_varint(pos, chunk_end) else {
                return false;
            };
            let field = tag >> 3;
            let wire = tag & 7;
            if field == 1 && wire == 2 {
                let Some((msg_len, msg_start)) = reader.read_varint(after_tag, chunk_end) else {
                    return false;
                };
                let Some(msg_end) = msg_start.checked_add(msg_len).filter(|&n| n <= chunk_end) else {
                    return false;
                };
                let mut mpos = msg_start;
                let mut topic_id: Option<u32> = None;
                let mut time = 0u64;
                let mut payload_offset = msg_end;
                let mut payload_len = 0u32;
                while mpos < msg_end {
                    let Some((mtag, mafter_tag)) = reader.read_varint(mpos, msg_end) else {
                        return false;
                    };
                    let mfield = mtag >> 3;
                    let mwire = mtag & 7;
                    if mfield == 1 && mwire == 2 {
                        let Some((len, after_len)) = reader.read_varint(mafter_tag, msg_end) else {
                            return false;
                        };
                        let Some(bytes) = reader.read_bytes(after_len, len as usize, msg_end) else {
                            return false;
                        };
                        if let Ok(name) = std::str::from_utf8(&bytes) {
                            topic_id = map.get(name).copied();
                        } else {
                            topic_id = None;
                        }
                        mpos = after_len + len;
                    } else if mfield == 2 && mwire == 0 {
                        let Some((val, next)) = reader.read_varint(mafter_tag, msg_end) else {
                            return false;
                        };
                        time = val;
                        mpos = next;
                    } else if mfield == 3 && mwire == 2 {
                        let Some((len, after_len)) = reader.read_varint(mafter_tag, msg_end) else {
                            return false;
                        };
                        let Some(next) = after_len.checked_add(len).filter(|&n| n <= msg_end) else {
                            return false;
                        };
                        let Ok(len_u32) = u32::try_from(len) else {
                            return false;
                        };
                        payload_offset = after_len;
                        payload_len = len_u32;
                        mpos = next;
                    } else {
                        let Some(next) = reader.skip_field(mafter_tag, mwire, msg_end) else {
                            return false;
                        };
                        mpos = next;
                    }
                }
                if let Some(id) = topic_id {
                    entries.push((time, payload_offset, payload_len, id));
                }
                pos = msg_end;
            } else {
                let Some(next) = reader.skip_field(after_tag, wire, chunk_end) else {
                    return false;
                };
                pos = next;
            }
        }
        true
    });

    if !ok {
        return false;
    }

    entries.sort_by_key(|e| e.0);
    let mut times = Vec::with_capacity(entries.len());
    let mut offsets = Vec::with_capacity(entries.len());
    let mut lengths = Vec::with_capacity(entries.len());
    let mut topic_ids = Vec::with_capacity(entries.len());
    for (t, o, l, id) in entries {
        times.push(t);
        offsets.push(o);
        lengths.push(l);
        topic_ids.push(id);
    }
    unsafe {
        chunk_locators(
            times.len(),
            times.as_ptr(),
            offsets.as_ptr(),
            lengths.as_ptr(),
            topic_ids.as_ptr(),
        );
    }
    true
}

fn rules() -> Option<TimestampRules> {
    let mut bytes = vec![0; unsafe { config_len() }];
    unsafe { read_config(bytes.as_mut_ptr(), bytes.len()) };
    let config = std::str::from_utf8(&bytes).ok()?;
    let mut rules = TimestampRules::default();
    let path = |value: &str| value.split('.').map(|s| s.parse::<u32>().ok().filter(|n| *n > 0 && *n < (1 << 29))).collect::<Option<Vec<_>>>();
    for line in config.lines().filter(|line| !line.trim().is_empty()) {
        let fields: Vec<_> = line.split_whitespace().collect();
        let [scope, name, axis, field, encoding, unit] = fields.as_slice() else { return None };
        let rule = if *encoding == "seconds-nanos" {
            TimestampRule::SecondsNanos { seconds: path(field)?, nanos: path(unit)? }
        } else {
            let time_unit = match *unit {
                "ns" => TimeUnit::Nanoseconds, "us" => TimeUnit::Microseconds,
                "ms" => TimeUnit::Milliseconds, "s" => TimeUnit::Seconds,
                _ => return None,
            };
            let encoding = match *encoding {
                "varint" => ScalarEncoding::Varint(time_unit),
                "fixed32" => ScalarEncoding::Fixed32(time_unit),
                "fixed64" => ScalarEncoding::Fixed64(time_unit),
                "float32" if *unit == "s" => ScalarEncoding::Float32Seconds,
                "float64" if *unit == "s" => ScalarEncoding::Float64Seconds,
                _ => return None,
            };
            TimestampRule::Scalar { path: path(field)?, encoding }
        };
        let target = match *scope {
            "topic" => &mut rules.by_topic, "type" => &mut rules.by_message_type,
            _ => return None,
        }.entry((*name).to_owned()).or_default();
        let slot = match *axis {
            "measured" => &mut target.measured, "published" => &mut target.published,
            _ => return None,
        };
        if slot.replace(rule).is_some() { return None; }
    }
    Some(rules)
}

#[unsafe(no_mangle)]
pub fn timeline(size: u64, axis: u32) -> bool {
    let Some(mut rules) = rules() else {
        report("Invalid timestamp rules");
        return false;
    };
    let mut file = File { pos: 0, size };
    let result = record::read_record_metadata(&mut file).and_then(|info|
        TimelineIndex::build(&mut [file], &[info], &mut rules, || false));
    let index = match result {
        Ok(index) => index,
        Err(e) => { report(&e.to_string()); return false; }
    };
    let axis = match axis {
        0 => TimeAxis::Recorded, 1 => TimeAxis::Measured, 2 => TimeAxis::Published,
        _ => return false,
    };
    let view = index.view(axis, MissingTime::UseRecorded);
    for topic in index.topics() {
        let id = index.topic_id(topic).unwrap();
        let stats = index.stats(id).unwrap();
        let stats = match axis {
            TimeAxis::Measured => &stats.measured,
            TimeAxis::Published => &stats.published,
            TimeAxis::Recorded => continue,
        };
        let fallback = stats.missing + stats.invalid + stats.unconfigured;
        if fallback > 0 {
            report(&format!("{topic}: {fallback} messages use recording time (missing, invalid or unconfigured timestamp)"));
        }
    }
    for item in view.range(0, u64::MAX, None) {
        let msg = item.message;
        let name = &index.topics()[msg.topic_id];
        unsafe { locator(name.as_ptr(), name.len(), item.playback_time, msg.payload_offset, msg.payload_len, msg.published.unwrap_or(0), msg.published.is_some()) };
    }
    true
}

// Keep upstream attribution with the asset even when packaged separately.
#[used]
#[unsafe(link_section = "cyberrecord.license")]
static LICENSE: [u8; include_bytes!("LICENSE").len()] = *include_bytes!("LICENSE");
#[used]
#[unsafe(link_section = "cyberrecord.notice")]
static NOTICE: [u8; include_bytes!("NOTICE").len()] = *include_bytes!("NOTICE");
