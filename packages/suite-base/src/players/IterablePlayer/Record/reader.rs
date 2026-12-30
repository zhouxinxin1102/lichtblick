// SPDX-License-Identifier: MPL-2.0
//! Synchronous imports run only in the file worker. No host pointer survives a callback.
mod descriptor;
mod protobuf;
#[allow(dead_code)]
mod record;
use std::io::{self, Read, Seek, SeekFrom};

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
    );
    fn chunk(offset: u64, size: u64, start: u64, end: u64);
    fn message(name: *const u8, len: usize, time: u64, data: *const u8, bytes: usize);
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
    let info = match record::read_record(&mut File { pos: 0, size }) {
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
            );
        }
    }
    for c in info.chunks {
        unsafe {
            chunk(c.body_offset + 16, c.body_size, c.begin_time, c.end_time);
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

// Keep upstream attribution with the asset even when packaged separately.
#[used]
#[unsafe(link_section = "cyberrecord.license")]
static LICENSE: [u8; include_bytes!("LICENSE").len()] = *include_bytes!("LICENSE");
#[used]
#[unsafe(link_section = "cyberrecord.notice")]
static NOTICE: [u8; include_bytes!("NOTICE").len()] = *include_bytes!("NOTICE");
