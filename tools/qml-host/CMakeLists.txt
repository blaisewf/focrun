cmake_minimum_required(VERSION 3.21)
project(controller-workbench-qml-host LANGUAGES CXX)

find_package(Qt6 REQUIRED COMPONENTS Core Gui Qml Quick)
qt_standard_project_setup()

qt_add_executable(controller-qml-descriptor descriptor.cpp)
target_compile_features(controller-qml-descriptor PRIVATE cxx_std_17)
target_link_libraries(controller-qml-descriptor PRIVATE Qt6::Core Qt6::Gui Qt6::Qml Qt6::Quick)
