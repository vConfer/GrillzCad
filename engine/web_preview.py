"""Single-file browser preview (three.js) of a set grill. Open the HTML in any browser."""
import base64
import json

import numpy as np
import trimesh

TEMPLATE = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>GrillzCAD preview</title>
<style>
:root{--bg:#111316;--fg:#e8e6e3;--muted:#9a9a9a;--panel:rgba(20,22,26,.85)}
html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font:14px/1.4 system-ui,sans-serif}
#c{position:fixed;inset:0}
#info{position:fixed;left:16px;top:16px;max-width:min(320px,calc(100vw - 32px));background:var(--panel);padding:12px 14px;border-radius:10px}
#info h1{font-size:15px;margin:0 0 6px}#info div{color:var(--muted)}#info b{color:var(--fg);font-weight:600}
#toggles{margin-top:8px;display:flex;gap:12px;flex-wrap:wrap}
</style>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"}}</script>
</head><body><canvas id="c"></canvas>
<div id="info"><h1>Grill with set stones</h1><div id="stats"></div>
<div id="toggles"><label><input type="checkbox" id="tStones" checked> Stones</label><label><input type="checkbox" id="tMetal" checked> Metal</label></div></div>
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
const scene=new THREE.Scene();scene.background=new THREE.Color(0x111316);
scene.add(new THREE.HemisphereLight(0xfff6e0,0x2a2016,1.6));
const cam=new THREE.PerspectiveCamera(35,1,0.1,1000);
const key=new THREE.DirectionalLight(0xffffff,2.2);cam.add(key);key.position.set(0.5,1,0.3);scene.add(cam);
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
  cam.position.copy(c).addScaledVector(v,sz*1.2);cam.up.set(0,0,1);ctl.target.copy(c);ctl.update();
});
function resize(){const w=innerWidth,h=innerHeight;r.setSize(w,h,false);cam.aspect=w/h;cam.updateProjectionMatrix();}
addEventListener('resize',resize);resize();
(function loop(){requestAnimationFrame(loop);ctl.update();r.render(scene,cam);})();
</script></body></html>
"""


def _decimate(mesh, max_faces):
    if len(mesh.faces) <= max_faces:
        return mesh
    try:
        return mesh.simplify_quadric_decimation(face_count=max_faces)
    except Exception:
        return mesh


def write_preview(grill, stones_mesh, path, report, max_faces=120_000):
    scene = trimesh.Scene()
    scene.add_geometry(_decimate(grill, max_faces), node_name="metal", geom_name="metal")
    if stones_mesh is not None:
        scene.add_geometry(stones_mesh, node_name="stones", geom_name="stones")
    glb = scene.export(file_type="glb")
    html = TEMPLATE.replace("__GLB__", base64.b64encode(glb).decode()).replace(
        "__REPORT__", json.dumps(report, default=lambda o: o.tolist() if isinstance(o, np.ndarray) else str(o))
    )
    with open(path, "w", encoding="utf-8") as f:
        f.write(html)
    return path
