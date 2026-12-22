"""Check a user's password through the system's PAM, with no extra libraries (ctypes only)."""

import ctypes
import ctypes.util
import os

_libpam = ctypes.CDLL(ctypes.util.find_library("pam") or "libpam.so.0")
_libc = ctypes.CDLL(ctypes.util.find_library("c") or "libc.so.6")

PAM_PROMPT_ECHO_OFF = 1
PAM_PROMPT_ECHO_ON = 2
PAM_SUCCESS = 0


class _PamHandle(ctypes.Structure):
    _fields_ = [("handle", ctypes.c_void_p)]


class _PamMessage(ctypes.Structure):
    _fields_ = [("msg_style", ctypes.c_int), ("msg", ctypes.c_char_p)]


class _PamResponse(ctypes.Structure):
    _fields_ = [("resp", ctypes.c_char_p), ("resp_retcode", ctypes.c_int)]


_CONV_FUNC = ctypes.CFUNCTYPE(
    ctypes.c_int,
    ctypes.c_int,
    ctypes.POINTER(ctypes.POINTER(_PamMessage)),
    ctypes.POINTER(ctypes.POINTER(_PamResponse)),
    ctypes.c_void_p,
)


class _PamConv(ctypes.Structure):
    _fields_ = [("conv", _CONV_FUNC), ("appdata_ptr", ctypes.c_void_p)]


_pam_start = _libpam.pam_start
_pam_start.restype = ctypes.c_int
_pam_start.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.POINTER(_PamConv), ctypes.POINTER(_PamHandle)]

_pam_authenticate = _libpam.pam_authenticate
_pam_authenticate.restype = ctypes.c_int
_pam_authenticate.argtypes = [_PamHandle, ctypes.c_int]

_pam_acct_mgmt = _libpam.pam_acct_mgmt
_pam_acct_mgmt.restype = ctypes.c_int
_pam_acct_mgmt.argtypes = [_PamHandle, ctypes.c_int]

_pam_end = _libpam.pam_end
_pam_end.restype = ctypes.c_int
_pam_end.argtypes = [_PamHandle, ctypes.c_int]

_calloc = _libc.calloc
_calloc.restype = ctypes.c_void_p
_calloc.argtypes = [ctypes.c_size_t, ctypes.c_size_t]

_strdup = _libc.strdup
_strdup.restype = ctypes.c_void_p
_strdup.argtypes = [ctypes.c_char_p]


def _service() -> str:
    """Alba's PAM service if present; otherwise the system's login service."""
    for name in ("alba", "login", "other"):
        if os.path.exists(f"/etc/pam.d/{name}"):
            return name
    return "login"


def authenticate(user: str, password: str) -> bool:
    secret = password.encode("utf-8")

    @_CONV_FUNC
    def conversation(n_messages, messages, responses, _data):
        address = _calloc(n_messages, ctypes.sizeof(_PamResponse))
        responses[0] = ctypes.cast(address, ctypes.POINTER(_PamResponse))
        for i in range(n_messages):
            if messages[i].contents.msg_style in (PAM_PROMPT_ECHO_OFF, PAM_PROMPT_ECHO_ON):
                responses[0][i].resp = ctypes.cast(_strdup(secret), ctypes.c_char_p)
                responses[0][i].resp_retcode = 0
        return PAM_SUCCESS

    handle = _PamHandle()
    conv = _PamConv(conversation, None)
    if _pam_start(_service().encode(), user.encode("utf-8"), ctypes.byref(conv), ctypes.byref(handle)) != PAM_SUCCESS:
        return False
    try:
        if _pam_authenticate(handle, 0) != PAM_SUCCESS:
            return False
        return _pam_acct_mgmt(handle, 0) == PAM_SUCCESS
    finally:
        _pam_end(handle, 0)


if __name__ == "__main__":
    # Used by the privileged helper: python3 -m alba_server.pam USER < password
    import sys
    sys.exit(0 if authenticate(sys.argv[1], sys.stdin.readline().rstrip("\n")) else 1)
