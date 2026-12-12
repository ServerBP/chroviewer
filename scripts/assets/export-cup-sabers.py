"""Export the supplied Cup saber bundles (requires UnityPy==1.25.4)."""

import argparse
import json
import math
import pathlib
import struct

import UnityPy
from UnityPy.helpers.MeshHelper import MeshHandler


HANDS = {"LeftSaber": "Left", "RightSaber": "Right"}


def transform(vector, hierarchy, normal=False):
    for node in hierarchy:
        scale = node["m_LocalScale"]
        x, y, z = (value / scale[axis] if normal else value * scale[axis] for value, axis in zip(vector, "xyz"))
        a, b, c, w = (node["m_LocalRotation"][axis] for axis in "xyzw")
        tx, ty, tz = 2 * (b * z - c * y), 2 * (c * x - a * z), 2 * (a * y - b * x)
        vector = (x + w * tx + b * tz - c * ty, y + w * ty + c * tx - a * tz, z + w * tz + a * ty - b * tx)
        if not normal:
            vector = tuple(value + node["m_LocalPosition"][axis] for value, axis in zip(vector, "xyz"))
    if normal:
        length = math.hypot(*vector)
        vector = tuple(value / length for value in vector)
    return (-vector[0], vector[1], vector[2])


def export(bundle, output, textures):
    objects = {obj.path_id: obj for obj in UnityPy.load(str(bundle)).objects}
    data = {
        key: obj.read_typetree()
        for key, obj in objects.items()
        if obj.type.name in {"GameObject", "Transform", "MeshRenderer", "MeshFilter", "Material", "MonoBehaviour"}
    }
    transforms = {
        value["m_GameObject"]["m_PathID"]: value
        for key, value in data.items()
        if objects[key].type.name == "Transform"
    }

    def hand_hierarchy(node):
        hierarchy = []
        while node is not None:
            game_object = data[node["m_GameObject"]["m_PathID"]]
            if not game_object["m_IsActive"]:
                break
            name = game_object["m_Name"]
            if name in HANDS:
                return HANDS[name], hierarchy
            hierarchy.append(node)
            node = data.get(node["m_Father"]["m_PathID"])
        return None, []

    gltf = {
        "asset": {"version": "2.0", "generator": "Cup saber UnityPy exporter"},
        "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
        "materials": [], "buffers": [{}], "bufferViews": [], "accessors": [],
    }
    binary = bytearray()
    material_indices = {}

    def accessor(values, fmt, kind, component, target):
        binary.extend(b"\0" * (-len(binary) % 4))
        offset = len(binary)
        flat = [value for row in values for value in row]
        binary.extend(struct.pack(f"<{len(flat)}{fmt}", *flat))
        view = len(gltf["bufferViews"])
        gltf["bufferViews"].append({"buffer": 0, "byteOffset": offset, "byteLength": len(binary) - offset, "target": target})
        index = len(gltf["accessors"])
        entry = {"bufferView": view, "componentType": component, "count": len(values), "type": kind}
        if kind == "VEC3":
            entry.update(min=[min(column) for column in zip(*values)], max=[max(column) for column in zip(*values)])
        gltf["accessors"].append(entry)
        return index

    def material_index(key):
        if key not in material_indices:
            material = data[key]
            props = material["m_SavedProperties"]
            floats, colors = dict(props["m_Floats"]), dict(props["m_Colors"])
            shader = objects[material["m_Shader"]["m_PathID"]].read_typetree()["m_ParsedForm"]["m_Name"]
            custom = floats.get("_CustomColors", float(floats.get("_Glow", 0) > 0 or floats.get("_Bloom", 0) > 0))
            role = "custom-glow" if custom else "surface"
            rgb = [colors["_Color"][axis] for axis in "rgb"]
            linear = [value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4 for value in rgb]
            material_indices[key] = len(gltf["materials"])
            gltf["materials"].append({
                "name": f'{material["m_Name"]}::{role}',
                "pbrMetallicRoughness": {"baseColorFactor": linear + [1]},
                "extras": {"unityShader": shader, "unityFloats": floats, "unityColors": colors},
            })
        return material_indices[key]

    for key, obj in objects.items():
        if obj.type.name != "MeshRenderer":
            continue
        renderer = data[key]
        game_object_id = renderer["m_GameObject"]["m_PathID"]
        side, hierarchy = hand_hierarchy(transforms[game_object_id])
        if side is None or not renderer["m_Enabled"]:
            continue
        game_object = data[game_object_id]
        components = [entry["component"]["m_PathID"] for entry in game_object["m_Component"]]
        mesh_filter = next(data[key] for key in components if objects[key].type.name == "MeshFilter")
        mesh = MeshHandler(objects[mesh_filter["m_Mesh"]["m_PathID"]].read())
        mesh.process()
        positions = [transform(vertex[:3], hierarchy) for vertex in mesh.m_Vertices]
        normals = [transform(normal[:3], hierarchy, normal=True) for normal in mesh.m_Normals]
        attributes = {
            "POSITION": accessor(positions, "f", "VEC3", 5126, 34962),
            "NORMAL": accessor(normals, "f", "VEC3", 5126, 34962),
        }
        if mesh.m_UV0:
            attributes["TEXCOORD_0"] = accessor([(uv[0], 1 - uv[1]) for uv in mesh.m_UV0], "f", "VEC2", 5126, 34962)
        # Match Chroviewer's Unity X reflection, including Unity's negatively scaled gears.
        reverse_winding = math.prod(node["m_LocalScale"][axis] for node in hierarchy for axis in "xyz") > 0
        triangles = 0
        for index, faces in enumerate(mesh.get_triangles()):
            material = material_index(renderer["m_Materials"][index]["m_PathID"])
            indices = accessor(
                [(vertex,) for face in faces for vertex in (reversed(face) if reverse_winding else face)],
                "H", "SCALAR", 5123, 34963,
            )
            name = f'{side}__{game_object["m_Name"]}_{index}'
            mesh_index = len(gltf["meshes"])
            gltf["meshes"].append({"name": name, "primitives": [{"attributes": attributes, "indices": indices, "material": material}]})
            gltf["scenes"][0]["nodes"].append(len(gltf["nodes"]))
            gltf["nodes"].append({"name": name, "mesh": mesh_index})
            triangles += len(faces)
        print(bundle.name, side, game_object["m_Name"], len(positions), "vertices", triangles, "triangles",
              "Z", min(row[2] for row in positions), max(row[2] for row in positions))

    binary.extend(b"\0" * (-len(binary) % 4))
    gltf["buffers"][0]["byteLength"] = len(binary)
    encoded = json.dumps(gltf, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 4)
    output.write_bytes(
        struct.pack("<III", 0x46546C67, 2, 28 + len(encoded) + len(binary))
        + struct.pack("<II", len(encoded), 0x4E4F534A) + encoded
        + struct.pack("<II", len(binary), 0x004E4942) + binary
    )
    for obj in objects.values():
        if obj.type.name == "Texture2D":
            texture = obj.read()
            if texture.m_Name in textures:
                texture.image.save(output.parent.parent / "textures" / textures[texture.m_Name])
    for key, obj in objects.items():
        if obj.type.name == "MonoBehaviour" and "PointStart" in data[key]:
            trail = data[key]
            points = [hand_hierarchy(data[trail[point]["m_PathID"]]) for point in ("PointStart", "PointEnd")]
            print(bundle.name, points[0][0], "trail", [transform((0, 0, 0), path) for _, path in points], "frames", trail["Length"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=pathlib.Path, default=pathlib.Path("public/sabers"))
    root = parser.parse_args().root
    export(root / "source/XA-BSSC-V3.saber", root / "models/speed-cup.glb", {
        "soft trail": "speed-cup-trail.png", "lightning": "speed-cup-trail-displacement.png",
    })
    export(root / "source/SABA-Cup.saber", root / "models/saba-cup.glb", {"BS_Trail_Razor": "saba-cup-trail.png"})
