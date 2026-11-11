#include <CGAL/Exact_predicates_inexact_constructions_kernel.h>
#include <CGAL/Surface_mesh.h>
#include <CGAL/Mean_curvature_flow_skeletonization.h>
#include <CGAL/Polygon_mesh_processing/manifoldness.h>
#include <CGAL/Polygon_mesh_processing/self_intersections.h>
#include <CGAL/boost/graph/helpers.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <locale>
#include <map>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

using Kernel = CGAL::Exact_predicates_inexact_constructions_kernel;
using Mesh = CGAL::Surface_mesh<Kernel::Point_3>;
using Skeletonization = CGAL::Mean_curvature_flow_skeletonization<Mesh>;
using Skeleton = Skeletonization::Skeleton;
namespace PMP = CGAL::Polygon_mesh_processing;

static Mesh load_obj(const std::string& path) {
    std::ifstream input(path);
    if (!input) throw std::runtime_error("cannot open input OBJ");
    input.imbue(std::locale::classic());
    Mesh mesh;
    std::vector<Mesh::Vertex_index> vertices;
    std::vector<std::array<std::size_t, 3>> faces;
    std::string line;
    std::size_t line_number = 0;
    while (std::getline(input, line)) {
        ++line_number;
        std::istringstream stream(line);
        stream.imbue(std::locale::classic());
        std::string kind;
        stream >> kind;
        if (kind == "v") {
            double x, y, z;
            if (!(stream >> x >> y >> z) || !std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z))
                throw std::runtime_error("OBJ vertex must have three finite coordinates at line " + std::to_string(line_number));
            vertices.push_back(mesh.add_vertex(Kernel::Point_3(x, y, z)));
        } else if (kind == "f") {
            std::vector<std::size_t> indices;
            std::string token;
            while (stream >> token) {
                if (token[0] == '#') break;
                const auto slash = token.find('/');
                const std::string index_text = token.substr(0, slash);
                std::size_t parsed = 0;
                long long index;
                try { index = std::stoll(index_text, &parsed); }
                catch (...) { throw std::runtime_error("invalid OBJ face index"); }
                if (parsed != index_text.size() || index == 0) throw std::runtime_error("invalid OBJ face index");
                const long long resolved = index > 0 ? index - 1 : static_cast<long long>(vertices.size()) + index;
                if (resolved < 0 || resolved >= static_cast<long long>(vertices.size()))
                    throw std::runtime_error("OBJ face index outside vertex range");
                indices.push_back(static_cast<std::size_t>(resolved));
            }
            if (indices.size() != 3) throw std::runtime_error("input OBJ must be triangulated");
            faces.push_back({indices[0], indices[1], indices[2]});
        }
    }
    if (vertices.empty() || faces.empty()) throw std::runtime_error("input mesh is empty");
    for (const auto& face : faces) {
        const auto a = vertices[face[0]], b = vertices[face[1]], c = vertices[face[2]];
        if (a == b || b == c || a == c || CGAL::collinear(mesh.point(a), mesh.point(b), mesh.point(c)))
            throw std::runtime_error("input mesh has a degenerate triangle");
        if (mesh.add_face(a, b, c) == Mesh::null_face())
            throw std::runtime_error("input mesh is non-manifold or inconsistently oriented");
    }
    if (!CGAL::is_valid_polygon_mesh(mesh)) throw std::runtime_error("input mesh is invalid");
    if (!CGAL::is_closed(mesh)) throw std::runtime_error("input mesh must be closed (no boundary edges)");
    for (auto vertex : mesh.vertices()) {
        if (mesh.is_isolated(vertex)) throw std::runtime_error("input mesh has isolated vertices");
        if (PMP::is_non_manifold_vertex(vertex, mesh)) throw std::runtime_error("input mesh has a non-manifold vertex");
    }
    // MCF expects a connected closed triangle mesh. Keep original OBJ vertex IDs.
    std::vector<bool> visited(vertices.size(), false);
    std::vector<Mesh::Vertex_index> pending{vertices.front()};
    visited[0] = true;
    std::size_t reached = 0;
    while (!pending.empty()) {
        const auto vertex = pending.back();
        pending.pop_back();
        ++reached;
        for (auto neighbor : CGAL::vertices_around_target(mesh.halfedge(vertex), mesh)) {
            if (!visited[neighbor.idx()]) {
                visited[neighbor.idx()] = true;
                pending.push_back(neighbor);
            }
        }
    }
    if (reached != vertices.size()) throw std::runtime_error("input mesh must be connected");
    // Allow closed connected meshes with minor QEM decimation self-intersections to proceed to MCF skeletonization
    return mesh;
}

static void write_skeleton(const Skeleton& skeleton) {
    using Vertex = boost::graph_traits<Skeleton>::vertex_descriptor;
    std::map<Vertex, std::size_t> indices;
    std::size_t next = 0;
    for (auto vertex : boost::make_iterator_range(boost::vertices(skeleton))) indices[vertex] = next++;
    if (indices.empty()) throw std::runtime_error("CGAL produced an empty skeleton");
    // Buffer the entire response so errors never leave a partial JSON document.
    std::ostringstream output;
    output.imbue(std::locale::classic());
    output << std::setprecision(17) << "{\"vertices\":[";
    bool first = true;
    for (auto vertex : boost::make_iterator_range(boost::vertices(skeleton))) {
        const auto& point = skeleton[vertex].point;
        const double x = CGAL::to_double(point.x()), y = CGAL::to_double(point.y()), z = CGAL::to_double(point.z());
        if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z)) throw std::runtime_error("CGAL produced non-finite skeleton coordinates");
        if (!first) output << ',';
        first = false;
        output << '[' << x << ',' << y << ',' << z << ']';
    }
    output << "],\"edges\":[";
    first = true;
    for (auto edge : boost::make_iterator_range(boost::edges(skeleton))) {
        if (!first) output << ',';
        first = false;
        output << '[' << indices.at(boost::source(edge, skeleton)) << ',' << indices.at(boost::target(edge, skeleton)) << ']';
    }
    output << "],\"vertex_sources\":[";
    first = true;
    for (auto vertex : boost::make_iterator_range(boost::vertices(skeleton))) {
        if (!first) output << ',';
        first = false;
        output << '[';
        bool first_source = true;
        for (auto source : skeleton[vertex].vertices) {
            if (!first_source) output << ',';
            first_source = false;
            output << source.idx();
        }
        output << ']';
    }
    output << "]}\n";
    std::cout << output.str();
}

int main(int argc, char** argv) {
    try {
        if (argc != 2) throw std::runtime_error("usage: mmesh-protrusion-worker input.obj");
        Mesh mesh = load_obj(argv[1]);
        Skeleton skeleton;
        Skeletonization skeletonization(mesh);
        skeletonization(skeleton);
        write_skeleton(skeleton);
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "mmesh-protrusion-worker: " << error.what() << '\n';
        return 2;
    } catch (...) {
        std::cerr << "mmesh-protrusion-worker: unknown CGAL failure\n";
        return 3;
    }
}
