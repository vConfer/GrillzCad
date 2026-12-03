"""Single-file browser preview (three.js) of a set grill. Open the HTML in any browser."""
import base64
import json

import numpy as np
import trimesh

HEAD = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
"""

BODY = r"""<title>Grillz setting preview</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
:root{color-scheme:light dark;--bg:light-dark(#eceae6,#111316);--ink:light-dark(#1b1a18,#ece9e4);--muted:light-dark(#5d5a55,#a29f99);--panel:light-dark(rgba(255,255,255,.88),rgba(22,24,28,.86))}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
html,body{margin:0;height:100%;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,sans-serif;overflow:hidden}
#c{position:fixed;inset:0;width:100%;height:100%;display:block}
#info{position:fixed;left:max(16px,env(safe-area-inset-left,0px));top:max(16px,env(safe-area-inset-top,0px));max-width:min(330px,calc(100vw - 32px));background:var(--panel);padding:12px 14px;border-radius:10px}
#info h1{font-size:16px;margin:0 0 6px}#info div{color:var(--muted)}#info b{color:var(--ink);font-weight:600}
#toggles{margin-top:8px;display:flex;gap:14px;flex-wrap:wrap}
#toggles label{display:flex;gap:6px;align-items:center;min-height:32px}
#hint{margin-top:4px;font-size:13px}
</style>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"}}</script>
<canvas id="c"></canvas>
<div id="info"><h1>Grill with set stones</h1><div id="stats">Loading model…</div>
<div id="toggles"><label><input type="checkbox" id="tStones" checked> Stones</label><label><input type="checkbox" id="tMetal" checked> Metal</label></div>
<div id="hint">Drag to orbit, scroll or pinch to zoom.</div></div>
<script type="module">
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
const REPORT=__REPORT__, GLB="__GLB__";
const s=document.getElementById('stats'), w=REPORT.metal_weight_g||{};
s.innerHTML=`<b>${REPORT.stone_count}</b> stones · ${REPORT.stone_diameter_mm} mm · ~${REPORT.approx_total_carat} ct<br>`+
 `<b>${REPORT.prong_count}</b> prongs · style ${REPORT.params.style}<br>`+
 `Metal ${REPORT.metal_volume_mm3} mm³ · 14k ≈ ${w['14k']} g · 10k ≈ ${w['10k']} g`;
const canvas=document.getElementById('c');
const r=new THREE.WebGLRenderer({canvas,antialias:true});r.setPixelRatio(devicePixelRatio);
r.toneMapping=THREE.ACESFilmicToneMapping;
const scene=new THREE.Scene();scene.background=new THREE.Color(getComputedStyle(document.body).backgroundColor);
scene.add(new THREE.HemisphereLight(0xfff6e0,0x2a2016,2.2));
const cam=new THREE.PerspectiveCamera(35,1,0.1,1000);
const key=new THREE.DirectionalLight(0xffffff,2.8);cam.add(key);key.position.set(0.5,1,0.3);scene.add(cam);
const ctl=new OrbitControls(cam,canvas);ctl.enableDamping=true;
const gold=new THREE.MeshStandardMaterial({color:0xd9a93a,metalness:0.55,roughness:0.3});
const ice=new THREE.MeshPhysicalMaterial({color:0xf4f8ff,metalness:0.1,roughness:0.05,clearcoat:1,flatShading:true,specularIntensity:1});
const bytes=Uint8Array.from(atob(GLB),c=>c.charCodeAt(0));
new GLTFLoader().parse(bytes.buffer,'',g=>{
  const root=g.scene, groups={stones:[],metal:[]};
  root.traverse(o=>{if(o.isMesh){if(!o.geometry.attributes.normal)o.geometry.computeVertexNormals();const st=/stone/i.test(o.name);o.material=st?ice:gold;groups[st?'stones':'metal'].push(o);}});
  document.getElementById('tStones').onchange=e=>groups.stones.forEach(o=>o.visible=e.target.checked);
  document.getElementById('tMetal').onchange=e=>groups.metal.forEach(o=>o.visible=e.target.checked);
  scene.add(root);
  const box=new THREE.Box3().setFromObject(root),c=box.getCenter(new THREE.Vector3()),sz=box.getSize(new THREE.Vector3()).length();
  const v=new THREE.Vector3(...REPORT.view_direction).normalize();
  let up=new THREE.Vector3(...((REPORT.params&&REPORT.params.trim_axis)||[0,0,1])).normalize();if(Math.abs(up.dot(v))>0.9)up=Math.abs(v.y)<0.9?new THREE.Vector3(0,1,0):new THREE.Vector3(1,0,0);
  cam.position.copy(c).addScaledVector(v,sz*1.2);cam.up.copy(up);ctl.target.copy(c);ctl.update();
});
function resize(){const w=innerWidth,h=innerHeight;r.setSize(w,h,false);cam.aspect=w/h;cam.updateProjectionMatrix();}
addEventListener('resize',resize);resize();
(function loop(){requestAnimationFrame(loop);ctl.update();r.render(scene,cam);})();
</script>
"""


def _decimate(mesh, max_faces):
    if len(mesh.faces) <= max_faces:
        return mesh
    try:
        return mesh.simplify_quadric_decimation(face_count=max_faces)
    except Exception:
        return mesh


def write_preview(grill, stones_mesh, path, report, max_faces=120_000, standalone=True):
    scene = trimesh.Scene()
    scene.add_geometry(_decimate(grill, max_faces), node_name="metal", geom_name="metal")
    if stones_mesh is not None:
        scene.add_geometry(stones_mesh, node_name="stones", geom_name="stones")
    glb = scene.export(file_type="glb")
    template = (HEAD + "</head><body>\n" + BODY + "</body></html>\n") if standalone else BODY
    html = template.replace("__GLB__", base64.b64encode(glb).decode()).replace(
        "__REPORT__", json.dumps(report, default=lambda o: o.tolist() if isinstance(o, np.ndarray) else str(o))
    )
    with open(path, "w", encoding="utf-8") as f:
        f.write(html)
    return path
