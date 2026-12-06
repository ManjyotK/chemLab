// Mip generation for the scene texture (box filter).
@group(0) @binding(0) var mipSrc: texture_2d<f32>;
@group(0) @binding(1) var mipDst: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn mip(@builtin(global_invocation_id) gid: vec3u) {
  let dd = textureDimensions(mipDst);
  if (gid.x >= dd.x || gid.y >= dd.y) { return; }
  let sd = vec2i(textureDimensions(mipSrc)) - 1;
  let b = vec2i(gid.xy) * 2;
  let s = textureLoad(mipSrc, min(b, sd), 0) + textureLoad(mipSrc, min(b + vec2i(1, 0), sd), 0) +
          textureLoad(mipSrc, min(b + vec2i(0, 1), sd), 0) + textureLoad(mipSrc, min(b + vec2i(1, 1), sd), 0);
  textureStore(mipDst, vec2i(gid.xy), s * 0.25);
}
