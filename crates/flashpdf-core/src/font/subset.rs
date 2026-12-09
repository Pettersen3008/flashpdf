//! Sparse TrueType subset: glyph ids stay as they are, so `/W`, the show
//! strings and `/ToUnicode` need no remapping; unused glyphs become
//! zero-length `loca` entries and `numGlyphs` shrinks to the last used one.

use std::collections::BTreeSet;

use super::truetype::{be_i16, be_u16, be_u32, ttf_table};
use super::variable::Instance;

/// `None` on any malformed table; the caller then embeds the whole file. Under `instance`
/// the glyphs, advances and side bearings take its coordinates and the hinting stays out,
/// since `cvar` would move it too.
pub(super) fn subset(
    font: &[u8],
    used: &BTreeSet<u16>,
    instance: Option<&Instance>,
) -> Option<Vec<u8>> {
    let table = |tag: &[u8; 4]| ttf_table(font, tag).ok();
    let (head, hhea, hmtx, maxp, loca, glyf) = (
        table(b"head")?,
        table(b"hhea")?,
        table(b"hmtx")?,
        table(b"maxp")?,
        table(b"loca")?,
        table(b"glyf")?,
    );
    let glyphs = be_u16(maxp, 4).ok()?;
    let metrics = usize::from(be_u16(hhea, 34).ok()?);
    let long = be_i16(head, 50).ok()? != 0;
    let outline = |gid: usize| -> Option<&[u8]> {
        let offset = |index: usize| {
            if long {
                be_u32(loca, index * 4).ok().map(|value| value as usize)
            } else {
                be_u16(loca, index * 2)
                    .ok()
                    .map(|value| usize::from(value) * 2)
            }
        };
        glyf.get(offset(gid)?..offset(gid + 1)?)
    };

    // A bit per glyph id: the copy loop below visits every id up to the last kept one,
    // where a tree lookup each cost more than the copying.
    let mut keep = vec![0_u64; usize::from(glyphs).div_ceil(64)];
    let mut kept = |gid: u16| {
        let (word, bit) = (usize::from(gid / 64), 1 << (gid % 64));
        let new = keep.get(word)? & bit == 0;
        keep[word] |= bit;
        Some(new)
    };
    let mut pending: Vec<u16> = vec![0];
    pending.extend(used);
    let mut last = 0;
    while let Some(gid) = pending.pop() {
        if gid >= glyphs || !kept(gid)? {
            continue;
        }
        last = last.max(gid);
        let outline = outline(usize::from(gid))?;
        components(outline, |component| {
            pending.push(component);
        })?;
    }
    let count = usize::from(last) + 1;
    let is_kept = |gid: usize| keep[gid / 64] & (1 << (gid % 64)) != 0;

    let mut glyf_length = 0;
    for gid in (0..count).filter(|gid| is_kept(*gid)) {
        glyf_length += outline(gid)?.len().next_multiple_of(4);
    }
    let mut new_glyf = Vec::with_capacity(glyf_length);
    let mut new_loca = Vec::with_capacity((count + 1) * 4);
    let mut new_hmtx = Vec::with_capacity(count * 4);
    for gid in 0..count {
        new_loca.extend((new_glyf.len() as u32).to_be_bytes());
        if !is_kept(gid) {
            new_hmtx.extend([0; 4]);
            continue;
        }
        let metric = gid.min(metrics.checked_sub(1)?) * 4;
        let lsb = if gid < metrics {
            metric + 2
        } else {
            metrics * 4 + (gid - metrics) * 2
        };
        let lsb = hmtx.get(lsb..lsb + 2).unwrap_or(&[0, 0]);
        match instance {
            None => {
                new_glyf.extend(outline(gid)?);
                new_hmtx.extend(hmtx.get(metric..metric + 2)?);
                new_hmtx.extend(lsb);
            }
            Some(instance) => {
                let (glyph, x_min) = instance.glyph(gid as u16, outline(gid)?)?;
                new_glyf.extend(glyph);
                let advance =
                    i32::from(be_u16(hmtx, metric).ok()?) + instance.advance_delta(gid as u16);
                new_hmtx.extend((advance.clamp(0, 65535) as u16).to_be_bytes());
                match x_min {
                    Some(x_min) => new_hmtx.extend(x_min.to_be_bytes()),
                    None => new_hmtx.extend(lsb),
                }
            }
        }
        new_glyf.resize(new_glyf.len().next_multiple_of(4), 0);
    }
    new_loca.extend((new_glyf.len() as u32).to_be_bytes());

    let mut new_head = head.get(..54)?.to_vec();
    new_head[8..12].fill(0);
    new_head[50..52].copy_from_slice(&1_i16.to_be_bytes());
    let mut new_hhea = hhea.get(..36)?.to_vec();
    new_hhea[34..36].copy_from_slice(&(count as u16).to_be_bytes());
    let mut new_maxp = maxp.to_vec();
    new_maxp[4..6].copy_from_slice(&(count as u16).to_be_bytes());
    let mut post = vec![0, 3, 0, 0];
    post.extend(
        table(b"post")
            .and_then(|post| post.get(4..32))
            .unwrap_or(&[0; 28][..]),
    );

    // SFNT directories require ascending tags. Variable instances omit the hinting tables.
    let hint = |tag| if instance.is_none() { table(tag) } else { None };
    let tables = [
        (b"cvt ", hint(b"cvt ")),
        (b"fpgm", hint(b"fpgm")),
        (b"glyf", Some(new_glyf.as_slice())),
        (b"head", Some(new_head.as_slice())),
        (b"hhea", Some(new_hhea.as_slice())),
        (b"hmtx", Some(new_hmtx.as_slice())),
        (b"loca", Some(new_loca.as_slice())),
        (b"maxp", Some(new_maxp.as_slice())),
        (b"post", Some(post.as_slice())),
        (b"prep", hint(b"prep")),
    ];
    let tables = tables
        .iter()
        .copied()
        .filter_map(|(tag, data)| Some((tag, data?)));
    let count = tables.clone().count();
    let selector = count.ilog2() as u16;
    let search_range = 16_u16 << selector;
    let mut offset = 12 + count * 16;
    let size = offset
        + tables
            .clone()
            .map(|(_, data)| data.len().next_multiple_of(4))
            .sum::<usize>();
    let mut out = Vec::with_capacity(size);
    out.extend([0, 1, 0, 0]);
    out.extend((count as u16).to_be_bytes());
    out.extend(search_range.to_be_bytes());
    out.extend(selector.to_be_bytes());
    out.extend((count as u16 * 16 - search_range).to_be_bytes());
    for (tag, data) in tables.clone() {
        out.extend(tag);
        out.extend(checksum(data).to_be_bytes());
        out.extend((offset as u32).to_be_bytes());
        out.extend((data.len() as u32).to_be_bytes());
        offset += data.len().next_multiple_of(4);
    }
    for (_, data) in tables {
        out.extend(data);
        out.resize(out.len().next_multiple_of(4), 0);
    }
    Some(out)
}

/// Calls `found` with each glyph id a composite glyph references; none for simple glyphs.
fn components(outline: &[u8], mut found: impl FnMut(u16)) -> Option<()> {
    if outline.len() < 10 || be_i16(outline, 0).ok()? >= 0 {
        return Some(());
    }
    let mut at = 10;
    loop {
        let flags = be_u16(outline, at).ok()?;
        found(be_u16(outline, at + 2).ok()?);
        at += 4 + if flags & 1 != 0 { 4 } else { 2 };
        at += match flags & 0xc8 {
            0x08 => 2,
            0x40 => 4,
            0x80 => 8,
            _ => 0,
        };
        if flags & 0x20 == 0 {
            return Some(());
        }
    }
}

fn checksum(data: &[u8]) -> u32 {
    let words = data.chunks_exact(4);
    let mut tail = [0; 4];
    tail[..words.remainder().len()].copy_from_slice(words.remainder());
    words
        .map(|word| u32::from_be_bytes([word[0], word[1], word[2], word[3]]))
        .fold(u32::from_be_bytes(tail), u32::wrapping_add)
}

/// Six-letter subset prefix from an FNV-1a hash of the used glyph set.
pub(super) fn tag(used: &BTreeSet<u16>) -> String {
    let mut hash = 0x811c_9dc5_u32;
    for byte in used.iter().flat_map(|gid| gid.to_be_bytes()) {
        hash = (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193);
    }
    (0..6)
        .map(|_| {
            let letter = char::from(b'A' + (hash % 26) as u8);
            hash /= 26;
            letter
        })
        .collect()
}
