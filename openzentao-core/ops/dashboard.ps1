param([ValidateSet('install','watch','status','remove')][string]$Action='status',[string]$Runtime)
$ErrorActionPreference='Stop'
$name='OpenZenTao-Core-Progress'
$root=Split-Path $PSScriptRoot
$file=Join-Path $root 'scripts\progress-server.mjs'
$uri='http://127.0.0.1:17841/healthz'
$shortcut=Join-Path ([Environment]::GetFolderPath('Startup')) "$name.lnk"
$task=Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
$state=Join-Path $root '.local\progress'
$stop=Join-Path $state 'stop'
function Read-Health {
  try {Invoke-RestMethod -Uri $uri -TimeoutSec 3} catch {return $null}
}
if($Action -eq 'watch'){
  $lock=[Threading.Mutex]::new($false,"Local\$name")
  try {$owned=$lock.WaitOne(0)} catch [Threading.AbandonedMutexException] {$owned=$true}
  if(!$owned){exit}
  $child=$null
  try {
    while(!(Test-Path -LiteralPath $stop)){
      if(!$child -or $child.HasExited){
        if(!(Read-Health)){
          $child=Start-Process -FilePath $Runtime -ArgumentList ('"'+$file+'"') -WorkingDirectory $root -WindowStyle Hidden -PassThru
        }
        $miss=0
      } else {
        $health=Read-Health
        if($health.service -eq 'openzentao-progress' -and $health.pid -eq $child.Id){$miss=0}else{$miss++}
        if($miss -ge 3 -and !$child.HasExited){$child.Kill()}
      }
      Start-Sleep -Seconds 5
    }
  } finally {
    if($child -and !$child.HasExited){$child.Kill()}
    $lock.ReleaseMutex()
    $lock.Dispose()
  }
  exit
}
$shell=New-Object -ComObject WScript.Shell
if($task -and !$task.Actions.Arguments.Contains($PSCommandPath)){throw 'Task name already used'}
if((Test-Path -LiteralPath $shortcut) -and !$shell.CreateShortcut($shortcut).Arguments.Contains($PSCommandPath)){throw 'Startup link name already used'}
if($Action -eq 'remove'){
  if(Test-Path -LiteralPath $state){New-Item -Path $stop -ItemType File -Force | Out-Null}
  if($task){Unregister-ScheduledTask -TaskName $name -Confirm:$false}
  if(Test-Path -LiteralPath $shortcut){Remove-Item -LiteralPath $shortcut}
  return
}
if($Action -eq 'install'){
  $health=Read-Health
  if($health -and $health.service -ne 'openzentao-progress'){throw 'Port in use'}
  if(!$health -and (Get-NetTCPConnection -LocalPort 17841 -State Listen -ErrorAction SilentlyContinue)){throw 'Port in use'}
  New-Item -ItemType Directory -Path $state -Force | Out-Null
  if(Test-Path -LiteralPath $stop){Remove-Item -LiteralPath $stop}
  $Runtime=node -p "require('fs').realpathSync(process.execPath)"
  $exe="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  $arguments="-NoProfile -NonInteractive -WindowStyle Hidden -File "+'"'+$PSCommandPath+'" watch -Runtime "'+$Runtime+'"'
  $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
  $launch=New-ScheduledTaskAction -Execute $exe -Argument $arguments -WorkingDirectory $root
  $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
  if(!$task -and !(Test-Path -LiteralPath $shortcut)){
    foreach($mode in 'S4U','Interactive'){
      try {
        $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType $mode -RunLevel Limited
        $trigger=if($mode -eq 'S4U'){New-ScheduledTaskTrigger -AtStartup}else{New-ScheduledTaskTrigger -AtLogOn -User $user}
        $task=Register-ScheduledTask -TaskName $name -Action $launch -Settings $settings -Principal $principal -Trigger $trigger
        break
      }catch{Write-Warning "$mode unavailable: $($_.Exception.Message)"}
    }
  }
  if($task){
    Start-ScheduledTask -TaskName $name
  }else{
    $link=$shell.CreateShortcut($shortcut)
    $link.TargetPath=$exe
    $link.Arguments=$arguments
    $link.WorkingDirectory=$root
    $link.WindowStyle=7
    $link.Save()
    Start-Process -FilePath $exe -ArgumentList $arguments -WindowStyle Hidden
  }
  for($i=0;$i -lt 10 -and !(Read-Health);$i++){Start-Sleep -Seconds 1}
  if((Read-Health).service -ne 'openzentao-progress'){throw 'Board did not start'}
}
[pscustomobject]@{Health=Read-Health;TaskMode=$task.Principal.LogonType;StartupLink=(Test-Path -LiteralPath $shortcut)} | ConvertTo-Json
