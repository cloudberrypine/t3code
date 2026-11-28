/** Polyzonia: a mesh drawn small, as the mesh preview draws it: its triangles in their colours, at rest. */
import {
  meshBounds,
  meshColor,
  meshViewport,
  skinMesh,
  type PolyzoniaMesh,
} from "@t3tools/client-runtime/polyzonia-mesh";

export function MeshThumbnail({ mesh, size = 56 }: { mesh: PolyzoniaMesh; size?: number }) {
  const vertices = skinMesh(mesh, mesh.joints);
  const view = meshViewport(meshBounds(mesh), size, size);
  const at = (index: number) => {
    const point = vertices[index]!;
    return `${point.x * view.scale + view.x},${point.y * view.scale + view.y}`;
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden
      className="block shrink-0"
    >
      {mesh.layers.flatMap((layer, l) =>
        layer.triangles.map((triangle, t) => (
          <polygon
            // oxlint-disable-next-line react/no-array-index-key -- a triangle's place in its layer is its identity.
            key={`${l}:${t}`}
            points={triangle.indices.map(at).join(" ")}
            fill={meshColor(triangle.color)}
          />
        )),
      )}
    </svg>
  );
}
