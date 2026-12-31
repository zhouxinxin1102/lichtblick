// SPDX-License-Identifier: MPL-2.0
//! Synchronous imports run only in the file worker. No host pointer survives a callback.
mod descriptor;
mod protobuf;
#[allow(dead_code)]
mod record;
#[allow(dead_code)]
mod timeline;
use timeline::{TimestampRules, TimestampRule, ScalarEncoding, TimeUnit, TimeAxis, MissingTime, TimelineIndex};
use std::io::{self, Read, Seek, SeekFrom};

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
