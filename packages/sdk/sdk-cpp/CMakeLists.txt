cmake_minimum_required(VERSION 3.16)

file(READ "${CMAKE_CURRENT_SOURCE_DIR}/package.json" PHASEO_PACKAGE_JSON)
string(REGEX MATCH "\"version\"[ \t\r\n]*:[ \t\r\n]*\"([^\"]+)\"" PHASEO_VERSION_MATCH "${PHASEO_PACKAGE_JSON}")
if(NOT CMAKE_MATCH_1)
  message(FATAL_ERROR "Could not read the C++ SDK version from package.json")
endif()
set(PHASEO_CPP_SDK_VERSION "${CMAKE_MATCH_1}")

project(phaseo_cpp_sdk VERSION ${PHASEO_CPP_SDK_VERSION} LANGUAGES CXX)

include(GNUInstallDirs)
include(CMakePackageConfigHelpers)

add_library(phaseo_sdk INTERFACE)
add_library(phaseo::sdk ALIAS phaseo_sdk)
set_target_properties(phaseo_sdk PROPERTIES EXPORT_NAME sdk)
target_include_directories(phaseo_sdk INTERFACE
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/src>
  $<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}/phaseo>)
target_compile_features(phaseo_sdk INTERFACE cxx_std_17)
target_compile_definitions(phaseo_sdk INTERFACE PHASEO_CPP_SDK_VERSION="${PHASEO_CPP_SDK_VERSION}")

install(TARGETS phaseo_sdk EXPORT phaseo-sdk-targets)
install(DIRECTORY src/ DESTINATION "${CMAKE_INSTALL_INCLUDEDIR}/phaseo"
  FILES_MATCHING PATTERN "*.hpp")
install(EXPORT phaseo-sdk-targets
  NAMESPACE phaseo::
  FILE phaseo-sdk-targets.cmake
  DESTINATION "${CMAKE_INSTALL_LIBDIR}/cmake/phaseo-sdk")
configure_package_config_file(
  "${CMAKE_CURRENT_SOURCE_DIR}/cmake/phaseo-sdk-config.cmake.in"
  "${CMAKE_CURRENT_BINARY_DIR}/phaseo-sdk-config.cmake"
  INSTALL_DESTINATION "${CMAKE_INSTALL_LIBDIR}/cmake/phaseo-sdk")
write_basic_package_version_file(
  "${CMAKE_CURRENT_BINARY_DIR}/phaseo-sdk-config-version.cmake"
  VERSION "${PHASEO_CPP_SDK_VERSION}"
  COMPATIBILITY SameMajorVersion)
install(FILES
  "${CMAKE_CURRENT_BINARY_DIR}/phaseo-sdk-config.cmake"
  "${CMAKE_CURRENT_BINARY_DIR}/phaseo-sdk-config-version.cmake"
  DESTINATION "${CMAKE_INSTALL_LIBDIR}/cmake/phaseo-sdk")

include(CTest)
if(BUILD_TESTING)
  foreach(test_name IN ITEMS workflows core_contract parameter_support)
    add_executable(${test_name} "tests/${test_name}.cpp")
    target_link_libraries(${test_name} PRIVATE phaseo::sdk)
    # These tests use assert(), including in Release builds.
    if(MSVC)
      target_compile_options(${test_name} PRIVATE /UNDEBUG)
    else()
      target_compile_options(${test_name} PRIVATE -UNDEBUG)
    endif()
    add_test(NAME ${test_name} COMMAND ${test_name})
  endforeach()
  foreach(smoke_name IN ITEMS smoke_chat smoke_responses)
    add_executable(${smoke_name} "tests/${smoke_name}.cpp")
    target_link_libraries(${smoke_name} PRIVATE phaseo::sdk)
  endforeach()
  find_program(NODE_EXECUTABLE node)
  if(NODE_EXECUTABLE)
    add_test(NAME local_http_smoke COMMAND "${NODE_EXECUTABLE}"
      "${CMAKE_CURRENT_SOURCE_DIR}/tests/local_smoke.mjs"
      "$<TARGET_FILE:smoke_chat>" "$<TARGET_FILE:smoke_responses>")
    set_tests_properties(local_http_smoke PROPERTIES TIMEOUT 15)
  endif()
endif()
