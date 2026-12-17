<#
.SYNOPSIS
注册 Windows 计划任务：每日 07:10 生成 PFC 晨报草稿到 Obsidian Vault。
用法示例（管理员或当前用户）：
  .\register_windows_tasks.ps1 -Repo "D:\path\pfc" -Vault "D:\path\ObsidianVault" -Token "pfc_dev_..." -HubUrl "http://127.0.0.1:8765"
说明：只写 PFC/briefs/YYYYMMDD.md（受管区块+用户备注），不自动修改 Todo.md。
#>
param(
  [Parameter(Mandatory=$true)][string]$Repo,
  [Parameter(Mandatory=$true)][string]$Vault,
  [Parameter(Mandatory=$true)][string]$Token,
  [string]$HubUrl = "http://127.0.0.1:8765",
  [string]$Python = "python"
)
$script = Join-Path $Repo "pfc-setup\scripts\pfc_agent_brief.py"
$argLine = "`"$script`" --hub `"$HubUrl`" --token `"$Token`" --date yesterday --kind morning --vault `"$Vault`""
$action = New-ScheduledTaskAction -Execute $Python -Argument $argLine -WorkingDirectory $Repo
$trigger = New-ScheduledTaskTrigger -Daily -At 7:10am
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName "PFC Morning Brief" -Action $action -Trigger $trigger -Settings $settings -Description "PFC 规则晨报草稿（不自动改任务）" -Force | Out-Null
Write-Output "已注册计划任务：PFC Morning Brief（每日 07:10；输出 $Vault\PFC\briefs）"