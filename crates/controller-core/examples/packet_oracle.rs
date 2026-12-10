// SPDX-License-Identifier: GPL-3.0-or-later

use std::io::{self, BufRead, Write};
use std::time::Instant;

use controller_core::frame::{encode, Decoder};

fn from_hex(text: &str) -> Vec<u8> {
    if text == "_" {
        return Vec::new();
    }
    let (pairs, remainder) = text.as_bytes().as_chunks::<2>();
    assert!(remainder.is_empty(), "invalid hex length");
    pairs
        .iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn write_hex(output: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    for &byte in bytes {
        write!(output, "{byte:02x}")?;
    }
    Ok(())
}

fn compare() -> io::Result<()> {
    let mut output = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        let line = line?;
        let mut words = line.split_whitespace();
        match words.next() {
            Some("E") => {
                let payload = from_hex(words.next().unwrap());
                if let Ok(frame) = encode(&payload) {
                    write_hex(&mut output, &frame)?;
                }
            }
            Some("D") => {
                let mut decoder = Decoder::default();
                for chunk in words {
                    decoder.push(&from_hex(chunk), |frame| {
                        write_hex(&mut output, frame).unwrap();
                        write!(output, ",").unwrap();
                    });
                    write!(output, "|")?;
                }
            }
            _ => panic!("expected E or D"),
        }
        writeln!(output)?;
    }
    output.flush()
}

fn benchmark(args: &[String]) {
    let [operation, length, chunk, count] = args else {
        panic!("expected operation length chunk count")
    };
    let length: usize = length.parse().unwrap();
    let chunk: usize = chunk.parse().unwrap();
    let count: u64 = count.parse().unwrap();
    let payload: Vec<u8> = (0..length).map(|index| (index * 37 + 13) as u8).collect();
    let wire = encode(&payload).unwrap();
    let chunks: Vec<_> = wire.chunks(chunk.max(1)).collect();
    let mut decoder = Decoder::default();
    let mut seen = 0;
    let mut check = 0;
    let start = Instant::now();
    for _ in 0..count {
        if operation == "encode" {
            let frame = encode(std::hint::black_box(&payload)).unwrap();
            check += (frame.len() + usize::from(frame[frame.len() - 2])) as u64;
            seen += 1;
        } else {
            for part in std::hint::black_box(&chunks) {
                decoder.push(part, |frame| {
                    check += (frame.len()
                        + usize::from(frame[0])
                        + usize::from(frame[frame.len() - 1])) as u64;
                    seen += 1;
                });
            }
        }
    }
    println!("{} {seen} {check}", start.elapsed().as_nanos());
}

fn main() -> io::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [] => compare(),
        [bench, rest @ ..] if bench == "bench" => {
            benchmark(rest);
            Ok(())
        }
        _ => panic!("invalid arguments"),
    }
}
