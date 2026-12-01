// A small Mapbox Vector Tile reader: the point features of one layer, with
// their properties and positions in longitude and latitude.  Enough to pick
// places (OpenMapTiles "poi") out of OpenFreeMap tiles without a library.

function reader(buf) {
  let pos = 0;
  const varint = () => {
    let v = 0, shift = 0, b;
    do {
      b = buf[pos++];
      v += (b & 0x7f) * 2 ** shift;
      shift += 7;
    } while (b & 0x80);
    return v;
  };
  return {
    get pos() { return pos; },
    set pos(p) { pos = p; },
    end: buf.length,
    varint,
    // Calls fn(field, wireType, end) for each field in [pos, end).
    fields(end, fn) {
      while (pos < end) {
        const key = varint(), field = Math.floor(key / 8), type = key & 7;
        if (type === 2) {
          const len = varint(), stop = pos + len;
          fn(field, type, stop);
          pos = stop;
        } else if (type === 0) {
          fn(field, type, pos);
        } else if (type === 1) { fn(field, type, pos); pos += 8; }
        else if (type === 5) { fn(field, type, pos); pos += 4; }
        else throw new Error(`unsupported wire type ${type}`);
      }
    },
    string(end) { return new TextDecoder().decode(buf.subarray(pos, end)); },
    packed(end) { const out = []; while (pos < end) out.push(varint()); return out; },
    double() { const v = new DataView(buf.buffer, buf.byteOffset + pos, 8).getFloat64(0, true); return v; },
    float() { return new DataView(buf.buffer, buf.byteOffset + pos, 4).getFloat32(0, true); },
  };
}

const zigzag = (n) => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

// Points in `layerName` of the tile z/x/y held in `bytes` (a Uint8Array).
export function readPoints(bytes, layerName, z, x, y) {
  const r = reader(bytes);
  const out = [];
  r.fields(r.end, (field, type, end) => {
    if (field !== 3 || type !== 2) { if (type === 0) r.varint(); return; }
    let name = null, extent = 4096;
    const keys = [], values = [], feats = [];
    r.fields(end, (f, t, e) => {
      if (f === 1 && t === 2) name = r.string(e);
      else if (f === 2 && t === 2) feats.push([r.pos, e]);
      else if (f === 3 && t === 2) keys.push(r.string(e));
      else if (f === 4 && t === 2) {
        let v = null;
        r.fields(e, (vf, vt, ve) => {
          if (vf === 1) v = r.string(ve);
          else if (vf === 2) v = r.float();
          else if (vf === 3) v = r.double();
          else if (vf >= 4 && vf <= 7) { const n = r.varint(); v = vf === 6 ? zigzag(n) : vf === 7 ? !!n : n; }
        });
        values.push(v);
      } else if (f === 5 && t === 0) extent = r.varint();
      else if (t === 0) r.varint();
    });
    if (name !== layerName) return;
    const n = 2 ** z;
    for (const [start, stop] of feats) {
      r.pos = start;
      let tags = [], geom = [], kind = 0;
      r.fields(stop, (f, t, e) => {
        if (f === 2 && t === 2) tags = r.packed(e);
        else if (f === 4 && t === 2) geom = r.packed(e);
        else if (f === 3 && t === 0) kind = r.varint();
        else if (t === 0) r.varint();
      });
      if (kind !== 1 || geom.length < 3) continue; // points only
      const px = zigzag(geom[1]), py = zigzag(geom[2]);
      const props = {};
      for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = values[tags[i + 1]];
      const lon = ((x + px / extent) / n) * 360 - 180;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * 180) / Math.PI;
      out.push({ lon, lat, props });
    }
    r.pos = end;
  });
  return out;
}
