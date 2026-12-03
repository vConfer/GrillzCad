import numpy as np


def estimate_visibility_axis(mesh):
    vertices = mesh.vertices
    centered = vertices - vertices.mean(axis=0)

    cov = np.cov(centered.T)
    eigenvalues, eigenvectors = np.linalg.eigh(cov)

    axis = eigenvectors[:, np.argmin(eigenvalues)]
    return axis / np.linalg.norm(axis)


def visible_faces_from_direction(mesh, direction,samples_u=25, samples_v=25):
    centers = mesh.triangles_center
    origin = centers.mean(axis=0)

    bbox = mesh.bounds
    size = np.linalg.norm(bbox[1] - bbox[0])

    direction = np.array(direction, dtype=float)
    direction /= np.linalg.norm(direction)

    camera = origin + direction * size * 3.0

    up = np.array([0.0, 0.0, 1.0])
    u_axis = np.cross(direction, up)

    if np.linalg.norm(u_axis) < 1e-6:
        up = np.array([0.0, 1.0, 0.0])
        u_axis = np.cross(direction, up)

    u_axis /= np.linalg.norm(u_axis)
    v_axis = np.cross(u_axis, direction)
    v_axis /= np.linalg.norm(v_axis)

    rel = centers - origin
    u_vals = rel @ u_axis
    v_vals = rel @ v_axis

    ray_origins = []
    ray_dirs = []

    for u in np.linspace(u_vals.min(), u_vals.max(), samples_u):
        for v in np.linspace(v_vals.min(), v_vals.max(), samples_v):
            ray_origins.append(camera + u * u_axis + v * v_axis)
            ray_dirs.append(-direction)

    ray_origins = np.array(ray_origins)
    ray_dirs = np.array(ray_dirs)

    locations, index_ray, index_tri = mesh.ray.intersects_location(
        ray_origins=ray_origins,
        ray_directions=ray_dirs,
        multiple_hits=False,
    )

    return list(set(int(i) for i in index_tri))


def visible_faces_per_face(mesh, direction, normal_threshold=0.2):
    """
    Every face that faces `direction` and is not hidden behind other geometry.

    Tests each candidate face individually (ray from its centre towards the
    viewer), so the full front surface is found regardless of mesh density.
    """
    direction = np.array(direction, dtype=float)
    direction /= np.linalg.norm(direction)

    facing = np.nonzero(mesh.face_normals @ direction > normal_threshold)[0]
    if len(facing) == 0:
        return []

    eps = 1e-3 * float(np.linalg.norm(mesh.extents))
    origins = mesh.triangles_center[facing] + direction * eps
    dirs = np.tile(direction, (len(facing), 1))

    occluded = mesh.ray.intersects_any(ray_origins=origins, ray_directions=dirs)

    return [int(f) for f in facing[~occluded]]


def visible_faces_from_camera(mesh, direction=None, normal_threshold=0.2):
    """
    Front (facial) surface of the model.

    direction: optional viewing direction (pointing from the teeth towards the
    viewer). If omitted, both sides of the thinnest PCA axis are tried and the
    side with the larger visible area wins. GUESS: on a full arch the thinnest
    axis may be vertical rather than front/back; pass `direction` explicitly then.
    """
    if direction is not None:
        faces = visible_faces_per_face(mesh, direction, normal_threshold)
        print(f"Visible faces: {len(faces)}")
        return faces

    axis = estimate_visibility_axis(mesh)
    faces_a = visible_faces_per_face(mesh, axis, normal_threshold)
    faces_b = visible_faces_per_face(mesh, -axis, normal_threshold)

    area = mesh.area_faces
    area_a = float(area[faces_a].sum()) if faces_a else 0.0
    area_b = float(area[faces_b].sum()) if faces_b else 0.0

    print(f"Visibility side A faces: {len(faces_a)} ({area_a:.1f} mm2)")
    print(f"Visibility side B faces: {len(faces_b)} ({area_b:.1f} mm2)")

    return faces_a if area_a >= area_b else faces_b
