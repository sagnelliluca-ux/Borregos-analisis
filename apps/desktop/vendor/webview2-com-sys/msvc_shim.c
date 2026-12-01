/*
 * Minimal MSVC C++ runtime pieces required by Microsoft's WebView2LoaderStatic.lib,
 * so the WebView2 loader can be linked statically into a MinGW (windows-gnu) build.
 * Result: the executable no longer depends on a separate WebView2Loader.dll.
 */
#include <windows.h>
#include <stdlib.h>
#include <stdint.h>

/* Symbols below are renamed to their MSVC-mangled names by build.rs (objcopy --redefine-sym). */

/* operator new(size_t, const std::nothrow_t&) */
void *bp_new_nothrow(size_t n, const void *nt);
void *bp_new_nothrow(size_t n, const void *nt) { (void)nt; return malloc(n ? n : 1); }
/* operator delete(void*, size_t) */
void bp_delete_sized(void *p, size_t n);
void bp_delete_sized(void *p, size_t n) { (void)n; free(p); }
/* operator new[](size_t) — throwing form: abort on exhaustion (no C++ exceptions here). */
void *bp_new_array(size_t n);
void *bp_new_array(size_t n) { void *p = malloc(n ? n : 1); if (!p) abort(); return p; }
/* operator delete[](void*) */
void bp_delete_array(void *p);
void bp_delete_array(void *p) { free(p); }
/* std::nothrow */
const char bp_nothrow = 0;

/* /GS stack protector. */
uintptr_t __security_cookie = (uintptr_t)0x00002B992DDFA232ULL;
void __security_check_cookie(uintptr_t cookie) { if (cookie != __security_cookie) abort(); }

/*
 * Thread-safe local statics ("magic statics").
 * _Init_thread_epoch is a thread-local int read by the compiled code via _tls_index;
 * it lives in the TLS template (.tls$) so every thread gets its own copy.
 * Keeping it at INT_MIN makes the fast path always defer to _Init_thread_header, which is correct.
 */
int _Init_thread_epoch __attribute__((section(".tls$BPW"))) = (int)0x80000000;
static SRWLOCK g_lock = SRWLOCK_INIT;
static CONDITION_VARIABLE g_cv = CONDITION_VARIABLE_INIT;
static int g_epoch = (int)0x80000000;

void _Init_thread_header(int *guard) {
  AcquireSRWLockExclusive(&g_lock);
  while (*guard == -1) SleepConditionVariableSRW(&g_cv, &g_lock, INFINITE, 0);
  if (*guard == 0) *guard = -1; /* this thread runs the initializer */
  ReleaseSRWLockExclusive(&g_lock);
}
void _Init_thread_footer(int *guard) {
  AcquireSRWLockExclusive(&g_lock);
  *guard = ++g_epoch;
  ReleaseSRWLockExclusive(&g_lock);
  WakeAllConditionVariable(&g_cv);
}
void _Init_thread_abort(int *guard) {
  AcquireSRWLockExclusive(&g_lock);
  *guard = 0;
  ReleaseSRWLockExclusive(&g_lock);
  WakeAllConditionVariable(&g_cv);
}
