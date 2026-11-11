cmake_minimum_required(VERSION 3.16)
project(sega_skeleton LANGUAGES CXX)

find_package(CGAL REQUIRED)
find_package(Eigen3 3.2 REQUIRED NO_MODULE)

add_executable(mmesh-protrusion-worker src/protrusion_main.cpp)
target_compile_features(mmesh-protrusion-worker PRIVATE cxx_std_17)
target_compile_definitions(mmesh-protrusion-worker PRIVATE CGAL_EIGEN3_ENABLED)
target_link_libraries(mmesh-protrusion-worker PRIVATE CGAL::CGAL Eigen3::Eigen)
install(TARGETS mmesh-protrusion-worker RUNTIME DESTINATION bin)
