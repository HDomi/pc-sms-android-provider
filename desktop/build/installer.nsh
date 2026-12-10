; electron-builder 가 설치 · 삭제 프로그램에 끼워 넣는 사용자 스크립트 (build/installer.nsh 는 자동으로 읽힌다).
;
; 왜 필요한가
;   앱은 동봉한 adb(resources\platform-tools\adb.exe)로 adb 서버를 띄운다. 앱이 비정상 종료되거나
;   작업 관리자로 꺼지면 이 서버가 설치 폴더에서 계속 돈다. 기본 "실행 중" 검사는 설치 폴더 안의
;   프로세스를 모두 앱으로 보는데, 끄는 단계는 끝내 adb 를 못 내릴 때가 있다(관리자 권한으로 뜬 서버 등).
;   그러면 제어판 삭제도, 새 버전 설치(기존 버전 삭제부터 한다)도 "실행 중"에서 멈춘다.
;
; 어떻게
;   업데이트면 앱이 스스로 끝날 때까지 먼저 기다리고(bridgeWaitAppExit),
;   기본 검사(_CHECK_APP_RUNNING) 앞뒤로 우리 adb 를 내린다.
;   1) 우리 포트의 adb 서버에 kill-server 를 보낸다. 서버가 스스로 내려가므로 권한이 높아도 통한다.
;   2) 그래도 설치 폴더에서 도는 adb.exe 가 있으면 강제 종료한다.
;   다른 프로그램(안드로이드 스튜디오 등)의 adb 는 경로 · 포트가 달라 건드리지 않는다.
;
; customCheckAppRunning 을 정의하면 기본 템플릿이 getProcessInfo.nsh 와 pid 변수를 빼므로 여기서 대신 넣는다.
; 삭제 프로그램은 customUnInit 보다 이 검사를 먼저 하므로 다른 훅(customInit · customUnInit)으로는 늦다.

!include "getProcessInfo.nsh"
Var pid

; src/main/main.ts 의 ADB_SERVER_PORT 와 같아야 한다
!define BRIDGE_ADB_PORT 5137
!define BRIDGE_ADB_EXE "resources\platform-tools\adb.exe"

!macro bridgeStopBundledAdb
  ${if} ${FileExists} "$INSTDIR\${BRIDGE_ADB_EXE}"
    DetailPrint "adb 서버 종료"
    nsExec::Exec `"$CmdPath" /C set ANDROID_ADB_SERVER_PORT=${BRIDGE_ADB_PORT}&& "$INSTDIR\${BRIDGE_ADB_EXE}" kill-server`
    Pop $0
    Sleep 500
  ${endIf}
  ${if} $IsPowerShellAvailable == 0
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | ? {$$_.Name -eq 'adb.exe' -and $$_.Path -and $$_.Path.StartsWith('$INSTDIR', 'CurrentCultureIgnoreCase')} | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
    Pop $0
    Sleep 300
  ${endIf}
!macroend

; 업데이트(--updated)로 뜬 설치 프로그램은 앱이 아직 끝나는 중일 때 시작된다.
; 기본 검사는 1초 남짓만 기다리고 강제 종료 · 재확인을 두 번 한 뒤 "닫을 수 없음" 창을 띄우므로,
; 앱이 스스로 정리(폰 터널 정리 · adb 서버 종료)를 마치고 끝날 때까지 최대 20초 먼저 기다린다.
!macro bridgeWaitAppExit
  ${if} ${isUpdated}
    Push $R8
    Push $R9
    StrCpy $R9 0
    ${Do}
      nsExec::Exec `"$CmdPath" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
      Pop $R8
      ${If} $R8 != 0
        ${ExitDo}
      ${EndIf}
      IntOp $R9 $R9 + 1
      ${If} $R9 >= 40
        ${ExitDo}
      ${EndIf}
      Sleep 500
    ${Loop}
    Pop $R9
    Pop $R8
  ${endIf}
!macroend

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro bridgeWaitAppExit
  !insertmacro bridgeStopBundledAdb
  !insertmacro _CHECK_APP_RUNNING
  ; 기본 검사가 앱을 강제로 끝낸 경우, 끝나기 직전에 앱이 띄운 adb 가 남을 수 있어 한 번 더 내린다
  !insertmacro bridgeStopBundledAdb
!macroend
