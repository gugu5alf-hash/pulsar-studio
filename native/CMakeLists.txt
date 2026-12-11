# Pulsar Studio – componentes nativos
#   pulsar-host:   proceso auxiliar que aloja plugins VST3 (y AudioUnit en macOS) para la app de escritorio.
#   test-plugins:  dos plugins VST3 mínimos (efecto de ganancia y sinte) usados por las pruebas automáticas.
#
#   cmake -S native -B native/build -DJUCE_DIR=/ruta/a/JUCE -DCMAKE_BUILD_TYPE=Release
#   cmake --build native/build --config Release
cmake_minimum_required(VERSION 3.22)
project(PULSAR_NATIVE VERSION 0.1.0)
set(CMAKE_CXX_STANDARD 17)
set(JUCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/JUCE" CACHE PATH "Ruta a JUCE 8")
add_subdirectory(${JUCE_DIR} juce)
add_subdirectory(pulsar-host)
option(PULSAR_TEST_PLUGINS "Compilar los plugins de prueba" ON)
if(PULSAR_TEST_PLUGINS)
  add_subdirectory(test-plugins)
endif()
