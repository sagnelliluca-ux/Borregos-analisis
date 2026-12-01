Vendored copy of webview2-com-sys 0.39.1 (MIT/Apache-2.0, includes Microsoft's WebView2 SDK loader library).
Changes for Borregos Performance:
- windows-gnu links the static loader `WebView2LoaderStatic.lib` (like MSVC builds) instead of `WebView2Loader.dll`,
  so the application is a single .exe with no loader DLL next to it.
- `msvc_shim.c` provides the few MSVC C++ runtime symbols that library needs under MinGW
  (operator new/delete, std::nothrow, thread-safe static init, /GS cookie); `build.rs` renames them with objcopy.
- Only the x64 static library is shipped.
