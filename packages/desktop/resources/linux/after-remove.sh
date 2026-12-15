#!/bin/bash

# Delete the link to the binary
if type update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/${executable}'
else
    rm -f '/usr/bin/${executable}'
fi

APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'

# Remove and unload apparmor profile.
if [ -f "$APPARMOR_PROFILE_DEST" ]; then
  if apparmor_status --enabled > /dev/null 2>&1; then
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
    fi
  fi
  rm -f "$APPARMOR_PROFILE_DEST"
fi

# Remove only this channel's plugin environment and `vkx` link.
APP_DIR='/opt/${sanitizedProductName}'
rm -f '/etc/profile.d/vulkara-${executable}.sh'
if [ -L /usr/bin/vkx ] && [ "$(readlink /usr/bin/vkx)" = "$APP_DIR/vkx" ]; then
  rm -f /usr/bin/vkx
fi
