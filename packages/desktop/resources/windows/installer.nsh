; electron-builder names a one-click per-user install directory after the package name, which every
; channel shares, so Vulkara, Vulkara Beta and Vulkara Dev all installed into one "@vulkaradesktop"
; directory and each channel's installer and uninstaller replaced or deleted the others' files.
; Each channel now installs into a directory named after its app ID, like its data directory.
; Only the installer moves, and NSIS rejects a variable that the uninstaller build never sets.
!ifndef BUILD_UNINSTALLER
  Var /GLOBAL sharedInstallDir
!endif

; 用户环境变量写在 HKCU\Environment 下；安装器测试会覆盖这个键，避免测试程序碰开发机的真实环境。
!ifndef VULKARA_ENV_REGISTRY_KEY
  !define VULKARA_ENV_REGISTRY_KEY "Environment"
!endif

; 记录已安装 channel 的安装根目录，用于在多 channel 并存时交接共享环境变量。
!ifndef VULKARA_CHANNELS_REGISTRY_KEY
  !define VULKARA_CHANNELS_REGISTRY_KEY "Software\Vulkara\Channels"
!endif

; 把 DIR 作为新条目追加到用户 PATH，已存在完整条目时跳过（CompareStringOrdinal 忽略大小写）。
; PATH 必须写成 REG_EXPAND_SZ，否则 `%USERPROFILE%\...`、`%JAVA_HOME%\bin` 会变成不展开的字面量。
; 所有空条目（包括尾分号代表的末尾空条目）都原样保留，所以新条目始终用 `;` 连接。
; NSIS 字符串变量最长只有 NSIS_MAX_STRLEN-1（默认 1023）个字符，用户 PATH 很容易更长，
; 所以整条 PATH 只放在 System::Call 分配的缓冲区里，不经过 NSIS 变量，避免被静默截断。
; 会覆盖 $0-$6、$R0-$R9。
!macro vulkaraAddPath DIR
  StrLen $R7 "${DIR}"
  System::Call 'advapi32::RegCreateKeyExW(p 0x80000001, w "${VULKARA_ENV_REGISTRY_KEY}", i 0, p 0, i 0, i 0x2001F, p 0, *p .r0, *i .r2) i .r1'
  ${If} $1 == 0
    System::Call 'advapi32::RegQueryValueExW(p r0, w "Path", p 0, *i .r2, p 0, *i 0 r3) i .r1'
    ${If} $1 == 0
      IntOp $4 $3 + 2
      System::Alloc $4
      Pop $R0
      System::Call 'advapi32::RegQueryValueExW(p r0, w "Path", p 0, *i .r2, p R0, *i r3 r5) i .r1'
      ${If} $1 == 0
        IntOp $R2 $R0 + $5
        System::Call "*$R2(h 0)"
        System::Call 'kernel32::lstrlenW(p R0) i .R1'
        StrCpy $5 0
        StrCpy $R3 $R0
        IntOp $R2 $R1 * 2
        IntOp $R2 $R2 + $R0
        ${Do}
          ${If} $R3 == $R2
            StrCpy $R4 0
            StrCpy $R5 $R2
          ${Else}
            System::Call 'shlwapi::StrStrIW(p R3, w ";") p .R4'
            ${If} $R4 == 0
              StrCpy $R5 $R2
            ${Else}
              StrCpy $R5 $R4
            ${EndIf}
          ${EndIf}
          IntOp $R6 $R5 - $R3
          IntOp $R6 $R6 / 2
          System::Call 'kernel32::CompareStringOrdinal(p R3, i R6, w "${DIR}", i R7, i 1) i .r6'
          ${If} $6 == 2
            StrCpy $5 1
            ${ExitDo}
          ${EndIf}
          ${If} $R4 == 0
            ${ExitDo}
          ${EndIf}
          IntOp $R3 $R4 + 2
        ${Loop}
        ${If} $5 == 1
          IntOp $6 $R1 * 2
          IntOp $6 $6 + 2
          System::Call 'advapi32::RegSetValueExW(p r0, w "Path", i 0, i 2, p R0, i r6) i .r1'
        ${Else}
          ${If} $R1 == 0
            IntOp $R8 $R7 + 1
            IntOp $R8 $R8 * 2
            System::Alloc $R8
            Pop $R9
            System::Call 'kernel32::lstrcpyW(p R9, w "${DIR}")'
          ${Else}
            IntOp $R8 $R1 + 1
            IntOp $R8 $R8 + $R7
            IntOp $R8 $R8 + 1
            IntOp $R8 $R8 * 2
            System::Alloc $R8
            Pop $R9
            System::Call 'kernel32::lstrcpyW(p R9, p R0)'
            System::Call 'kernel32::lstrcatW(p R9, w ";")'
            System::Call 'kernel32::lstrcatW(p R9, w "${DIR}")'
          ${EndIf}
          System::Call 'advapi32::RegSetValueExW(p r0, w "Path", i 0, i 2, p R9, i R8) i .r1'
          System::Free $R9
        ${EndIf}
      ${EndIf}
      System::Free $R0
    ${Else}
      WriteRegExpandStr HKCU "${VULKARA_ENV_REGISTRY_KEY}" Path "${DIR}"
    ${EndIf}
    System::Call 'advapi32::RegCloseKey(p r0)'
  ${EndIf}
!macroend

; 从用户 PATH 中移除 DIR，逐项保留其他条目（包括空条目和尾分号），删空时移除整个值。
; 同样整条 PATH 不经过 NSIS 字符串变量，避免长 PATH 被截断。
; 会覆盖 $0-$9、$R0-$R9。
!macro vulkaraRemovePath DIR
  StrLen $R7 "${DIR}"
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${VULKARA_ENV_REGISTRY_KEY}", i 0, i 0x2001F, *p .r0) i .r1'
  ${If} $1 == 0
    System::Call 'advapi32::RegQueryValueExW(p r0, w "Path", p 0, *i .r2, p 0, *i 0 r3) i .r1'
    ${If} $1 == 0
      IntOp $4 $3 + 2
      System::Alloc $4
      Pop $R0
      System::Call 'advapi32::RegQueryValueExW(p r0, w "Path", p 0, *i .r2, p R0, *i r3 r4) i .r1'
      ${If} $1 == 0
        IntOp $R2 $R0 + $4
        System::Call "*$R2(h 0)"
        System::Call 'kernel32::lstrlenW(p R0) i .R1'
        IntOp $R8 $R1 * 2
        IntOp $R8 $R8 + 2
        System::Alloc $R8
        Pop $R9
        StrCpy $6 0
        StrCpy $7 0
        IntOp $R2 $R1 * 2
        IntOp $R2 $R2 + $R0
        StrCpy $R3 $R0
        StrCpy $R8 $R9
        ${Do}
          ${If} $R3 == $R2
            StrCpy $R4 0
            StrCpy $R5 $R2
          ${Else}
            System::Call 'shlwapi::StrStrIW(p R3, w ";") p .R4'
            ${If} $R4 == 0
              StrCpy $R5 $R2
            ${Else}
              StrCpy $R5 $R4
            ${EndIf}
          ${EndIf}
          IntOp $R6 $R5 - $R3
          IntOp $R6 $R6 / 2
          System::Call 'kernel32::CompareStringOrdinal(p R3, i R6, w "${DIR}", i R7, i 1) i .r5'
          ${If} $5 == 2
            StrCpy $6 1
          ${Else}
            ${If} $7 == 1
              System::Call "*$R8(h 59)"
              IntOp $R8 $R8 + 2
            ${EndIf}
            StrCpy $7 1
            IntOp $R5 $R6 * 2
            System::Call 'kernel32::RtlMoveMemory(p R8, p R3, i R5)'
            IntOp $R8 $R8 + $R5
          ${EndIf}
          ${If} $R4 == 0
            ${ExitDo}
          ${EndIf}
          IntOp $R3 $R4 + 2
        ${Loop}
        System::Call "*$R8(h 0)"
        IntOp $8 $R8 - $R9
        IntOp $8 $8 / 2
        ${If} $8 == 0
          DeleteRegValue HKCU "${VULKARA_ENV_REGISTRY_KEY}" Path
        ${ElseIf} $6 == 1
          IntOp $9 $8 * 2
          IntOp $9 $9 + 2
          System::Call 'advapi32::RegSetValueExW(p r0, w "Path", i 0, i 2, p R9, i r9) i .r1'
        ${EndIf}
        System::Free $R9
      ${EndIf}
      System::Free $R0
    ${EndIf}
    System::Call 'advapi32::RegCloseKey(p r0)'
  ${EndIf}
!macroend

; 卸载时移除本 channel 的安装记录。VULKARA_DIR_ROOT / VULKARA_SDK_ROOT 是用户级共享变量，
; 多个 channel 并存时只能指向其中一个：若它们仍指向当前安装，转交给另一个仍注册且 CLI 存在的
; channel（SDK 变量要求目标仍带 sdk.json），没有其他 channel 时才删除，避免卸载一个 channel
; 把另一个 channel 的环境变量一起清掉。
; 会覆盖 $0-$5。
!macro vulkaraUnregisterEnvironment
  DeleteRegValue HKCU "${VULKARA_CHANNELS_REGISTRY_KEY}" "${APP_ID}"
  ReadRegStr $0 HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_DIR_ROOT
  ReadRegStr $5 HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_SDK_ROOT
  ${If} $0 == "$INSTDIR"
  ${OrIf} $5 == "$INSTDIR\resources\sdk"
    StrCpy $1 ""
    StrCpy $2 0
    ${Do}
      ClearErrors
      EnumRegValue $3 HKCU "${VULKARA_CHANNELS_REGISTRY_KEY}" $2
      ${If} $3 == ""
        ${ExitDo}
      ${EndIf}
      IntOp $2 $2 + 1
      ReadRegStr $4 HKCU "${VULKARA_CHANNELS_REGISTRY_KEY}" $3
      ${If} $4 != ""
      ${AndIf} $4 != "$INSTDIR"
      ${AndIf} ${FileExists} "$4\resources\vulkara-cli.exe"
        StrCpy $1 $4
        ${ExitDo}
      ${EndIf}
    ${Loop}
    ${If} $0 == "$INSTDIR"
      ${If} $1 == ""
        DeleteRegValue HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_DIR_ROOT
      ${Else}
        WriteRegStr HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_DIR_ROOT "$1"
      ${EndIf}
    ${EndIf}
    ${If} $5 == "$INSTDIR\resources\sdk"
      ${If} $1 == ""
        DeleteRegValue HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_SDK_ROOT
      ${ElseIf} ${FileExists} "$1\resources\sdk\sdk.json"
        WriteRegStr HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_SDK_ROOT "$1\resources\sdk"
      ${Else}
        DeleteRegValue HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_SDK_ROOT
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; 把安装根目录的 vkx.exe 指向内置 CLI 的硬链接。打包时不在 app.7z 里放第二份 vkx.exe，
; 因为 7za 不带 -snh 时会把它解成第二份 230 MB 的实体文件。
!macro vulkaraLinkCli
  ${If} ${FileExists} "$INSTDIR\resources\vulkara-cli.exe"
    Delete "$INSTDIR\vkx.exe"
    System::Call 'kernel32::CreateHardLinkW(w "$INSTDIR\vkx.exe", w "$INSTDIR\resources\vulkara-cli.exe", p 0) i .R0'
    ${If} $R0 == 0
      ; 非 NTFS 文件系统不支持硬链接时退回复制，保证 vkx.exe 仍可运行。
      CopyFiles /SILENT "$INSTDIR\resources\vulkara-cli.exe" "$INSTDIR\vkx.exe"
    ${EndIf}
  ${EndIf}
!macroend

; 通知资源管理器和新的 shell 重新加载环境变量；广播失败不影响安装。
!macro vulkaraBroadcastEnvironment
  System::Call 'user32::SendMessageTimeoutW(i 0xffff, i 0x001a, i 0, w "Environment", i 0x2, i 5000, i 0) i .r0'
!macroend

!macro customInit
  StrCpy $sharedInstallDir ""
  ${StdUtils.GetParentPath} $R0 $INSTDIR
  ${If} $INSTDIR == "$R0\${APP_FILENAME}"
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      StrCpy $sharedInstallDir $INSTDIR
      ; The old uninstaller would delete every channel's files from the shared directory, so the
      ; install skips it and removes only this channel's files afterwards. The install writes the
      ; uninstall entry again for the new directory.
      DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      !ifdef UNINSTALL_REGISTRY_KEY_2
        DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      !endif
    ${EndIf}
    StrCpy $INSTDIR "$R0\${APP_ID}"
  ${EndIf}
!macroend

!macro customInstall
  ; Chromium's sandbox needs read/execute access to the installed runtime files.
  ; https://github.com/electron/electron/issues/49143#issuecomment-3618354787
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-2:(OI)(CI)(RX)"'
  Pop $0
  !insertmacro leaveSharedInstall

  ; 为 `vkx` 和开发者终端持久化安装根目录与插件 SDK。安装目录加入 PATH 后，终端里直接运行 `vkx.exe`。
  !insertmacro vulkaraLinkCli
  WriteRegStr HKCU "${VULKARA_CHANNELS_REGISTRY_KEY}" "${APP_ID}" "$INSTDIR"
  WriteRegStr HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_DIR_ROOT "$INSTDIR"
  ${If} ${FileExists} "$INSTDIR\resources\sdk\sdk.json"
    WriteRegStr HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_SDK_ROOT "$INSTDIR\resources\sdk"
  ${Else}
    DeleteRegValue HKCU "${VULKARA_ENV_REGISTRY_KEY}" VULKARA_SDK_ROOT
  ${EndIf}
  !insertmacro vulkaraAddPath "$INSTDIR"
  !insertmacro vulkaraBroadcastEnvironment
!macroend

; The install mode page calls setInstallMode again when it is left, which reloads $INSTDIR from the
; registry and points it back at the shared directory customInit moved away from. The directory is
; recorded in $sharedInstallDir, so put $INSTDIR back onto this channel's directory before the
; directory page and again when the install section starts.
!macro vulkaraResumeInstallDir
  ${If} $sharedInstallDir != ""
  ${AndIf} $INSTDIR == $sharedInstallDir
    ${StdUtils.GetParentPath} $R0 $sharedInstallDir
    StrCpy $INSTDIR "$R0\${APP_ID}"
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
  !macro customInstallModeLeave
    !insertmacro vulkaraResumeInstallDir
  !macroend

  !macro customSectionInit
    !insertmacro vulkaraResumeInstallDir
  !macroend
!endif

; Removes this channel's files from the shared directory, and the directory with the files every
; channel shared once no other channel's uninstaller is left in it. A taskbar pin still starts the
; old executable, so it is pointed at the new one.
!macro leaveSharedInstall
  ${If} $sharedInstallDir != ""
  ${AndIf} $sharedInstallDir != $INSTDIR
    Delete "$sharedInstallDir\${APP_EXECUTABLE_FILENAME}"
    Delete "$sharedInstallDir\${UNINSTALL_FILENAME}"
    !insertmacro removeStagedUpdates $sharedInstallDir
    FindFirst $R0 $R1 "$sharedInstallDir\Uninstall *.exe"
    FindClose $R0
    ${If} $R1 == ""
      RMDir /r $sharedInstallDir
    ${EndIf}
    ${If} ${FileExists} "$QUICKLAUNCH\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk"
      CreateShortCut "$QUICKLAUNCH\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
      WinShell::SetLnkAUMI "$QUICKLAUNCH\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk" "${APP_ID}"
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    !insertmacro removeStagedUpdates $INSTDIR
    ; 硬链接不在安装文件清单里，卸载时必须自己删，否则会留下一个指向已删除 CLI 的实体。
    Delete "$INSTDIR\vkx.exe"
    !insertmacro vulkaraUnregisterEnvironment
    !insertmacro vulkaraRemovePath "$INSTDIR"
    !insertmacro vulkaraBroadcastEnvironment
  ${EndIf}
!macroend

; The stock check starts Windows PowerShell up to five times per installer and again in the old
; uninstaller, about 1.2 s each. This walks the process list in-process instead and keeps the stock
; behaviour: stop every process whose image lives under $INSTDIR. An update gives the quitting app
; 10 s to exit on its own; a manual install asks first, then stops it at once.
!macro customCheckAppRunning
  System::Call "kernel32::GetCurrentProcessId() i .R9"
  ; $R8 is the tick count after which processes still running are terminated.
  System::Call "kernel32::GetTickCount() i .R8"
  IntOp $R8 $R8 + 10000
  StrCpy $0 ""

  ${Do}
    System::Call "kernel32::GetTickCount() i .r1"
    IntOp $1 $1 - $R8
    StrCpy $R7 0
    System::Call "kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .R0"
    ${If} $R0 <> -1
      ; PROCESSENTRY32W for the 32-bit installer: nine 4-byte fields, then WCHAR szExeFile[260].
      System::Alloc 556
      Pop $R1
      System::Call "*$R1(i 556)"
      System::Call "kernel32::Process32FirstW(p R0, p R1) i .R2"
      ${DoWhile} $R2 != 0
        System::Call "*$R1(i, i, i .R3)"
        ${If} $R3 != $R9
          System::Call "kernel32::OpenProcess(i 0x1000, i 0, i R3) p .R4"
          ${If} $R4 != 0
            System::Call "kernel32::QueryFullProcessImageNameW(p R4, i 0, w .R5, *i ${NSIS_MAX_STRLEN}) i .R6"
            System::Call "kernel32::CloseHandle(p R4)"
            ${If} $R6 != 0
              ; A channel leaving the shared directory stops its own app there, but not the others'.
              StrCpy $2 0
              !ifndef BUILD_UNINSTALLER
                ${If} $sharedInstallDir != ""
                ${AndIf} $R5 == "$sharedInstallDir\${APP_EXECUTABLE_FILENAME}"
                  StrCpy $2 1
                ${EndIf}
              !endif
              StrLen $R6 "$INSTDIR\"
              StrCpy $R5 $R5 $R6
              ${If} $R5 == "$INSTDIR\"
                StrCpy $2 1
              ${EndIf}
              ${If} $2 == 1
                IntOp $R7 $R7 + 1
                ${If} $1 >= 0
                  System::Call "kernel32::OpenProcess(i 1, i 0, i R3) p .R4"
                  ${If} $R4 != 0
                    System::Call "kernel32::TerminateProcess(p R4, i 1)"
                    System::Call "kernel32::CloseHandle(p R4)"
                  ${EndIf}
                ${EndIf}
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
        System::Call "kernel32::Process32NextW(p R0, p R1) i .R2"
      ${Loop}
      System::Free $R1
      System::Call "kernel32::CloseHandle(p R0)"
    ${EndIf}

    ${If} $R7 == 0
      ${ExitDo}
    ${EndIf}

    ${If} $0 == ""
      StrCpy $0 "running"
      ${IfNot} ${isUpdated}
        ${If} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDCANCEL`
          Quit
        ${EndIf}
        System::Call "kernel32::GetTickCount() i .R8"
      ${EndIf}
      DetailPrint "$(appClosing)"
    ${ElseIf} $1 >= 2000
      ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
        Quit
      ${EndIf}
      System::Call "kernel32::GetTickCount() i .R8"
    ${EndIf}

    Sleep 100
  ${Loop}
!macroend

; Staged updates. Once an update has downloaded, the running app starts its installer with --stage.
; That unpacks the app next to the install directory, as "<install dir>.update-<payload hash>",
; while the user keeps working. After the restart, the install renames that directory into place
; instead of decompressing 700 MB. Anything unexpected falls back to the normal extraction.
!macro removeStagedUpdates DIR
  RMDir /r "${DIR}.staging"
  ${StdUtils.GetParentPath} $R8 "${DIR}"
  FindFirst $R9 $R7 "${DIR}.update-*"
  ${DoWhile} $R7 != ""
    RMDir /r "$R8\$R7"
    FindNext $R9 $R7
  ${Loop}
  FindClose $R9
!macroend

!ifndef BUILD_UNINSTALLER
!ifdef APP_64 | APP_ARM64
  !ifdef APP_64 & APP_ARM64
    !error "Staged updates expect one architecture per installer"
  !endif
  !ifdef APP_ARM64
    !define STAGED_PACKAGE "${APP_ARM64}"
    !define STAGED_PACKAGE_HASH "${APP_ARM64_HASH}"
    !define STAGED_PACKAGE_SIZE "${APP_ARM64_UNPACKED_SIZE}"
  !else
    !define STAGED_PACKAGE "${APP_64}"
    !define STAGED_PACKAGE_HASH "${APP_64_HASH}"
    !define STAGED_PACKAGE_SIZE "${APP_64_UNPACKED_SIZE}"
  !endif

  ; Runs first in .onInit, before the single-instance check, and exits 0 only when it staged.
  !macro preInit
    ${StdUtils.TestParameter} $R0 "stage"
    ${If} $R0 == "true"
      SetErrorLevel 2
      ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ; Leave room for the staged copy and as much again, in MB.
      ${DriveSpace} "$R1" "/D=F /S=M" $R2
      IntOp $R3 ${STAGED_PACKAGE_SIZE} / 512
      ${If} $R1 != ""
      ${AndIf} ${FileExists} "$R1\${APP_EXECUTABLE_FILENAME}"
      ${AndIf} $R2 > $R3
        !insertmacro removeStagedUpdates $R1
        ; Stage beside the directory the install will use, which customInit moves out of the shared one.
        ${StdUtils.GetParentPath} $R5 $R1
        ${If} $R1 == "$R5\${APP_FILENAME}"
          StrCpy $R1 "$R5\${APP_ID}"
          !insertmacro removeStagedUpdates $R1
        ${EndIf}
        InitPluginsDir
        ; Stored like the template's copy, so the installer keeps one copy of the payload.
        !ifdef COMPRESS
          SetCompress off
        !endif
        File /oname=$PLUGINSDIR\staged.7z "${STAGED_PACKAGE}"
        !ifdef COMPRESS
          SetCompress "${COMPRESS}"
        !endif
        ClearErrors
        SetOutPath "$R1.staging"
        ${IfNot} ${Errors}
          Nsis7z::Extract "$PLUGINSDIR\staged.7z"
          SetOutPath $PLUGINSDIR
          StrCpy $R4 "${STAGED_PACKAGE_HASH}" 16
          ClearErrors
          Rename "$R1.staging" "$R1.update-$R4"
          ${IfNot} ${Errors}
            SetErrorLevel 0
          ${EndIf}
        ${EndIf}
      ${EndIf}
      Quit
    ${EndIf}
  !macroend

  ; Called by the patched app-builder-lib template in place of extraction. Sets $R0 to "installed"
  ; when it moved the staged app into the empty install directory.
  !macro customInstallStagedApp
    StrCpy $R0 ""
    StrCpy $R1 "${STAGED_PACKAGE_HASH}" 16
    ${If} ${FileExists} "$INSTDIR.update-$R1\${APP_EXECUTABLE_FILENAME}"
      SetOutPath $PLUGINSDIR
      ; Removes the directory only while it is empty, so the rename never mixes two versions.
      RMDir $INSTDIR
      ClearErrors
      Rename "$INSTDIR.update-$R1" $INSTDIR
      ${IfNot} ${Errors}
        StrCpy $R0 "installed"
      ${EndIf}
      SetOutPath $INSTDIR
    ${EndIf}
    !insertmacro removeStagedUpdates $INSTDIR
  !macroend
!endif
!endif
