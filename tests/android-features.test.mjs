import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('Android 清单声明人声唤醒与持续足迹所需权限和前台服务', () => {
  const manifest = read('android/AndroidManifest.xml');
  for (const perm of [
    'android.permission.RECORD_AUDIO',
    'android.permission.ACCESS_BACKGROUND_LOCATION',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_LOCATION',
    'android.permission.FOREGROUND_SERVICE_MICROPHONE',
  ]) {
    assert.ok(manifest.includes(perm), `Manifest 缺少权限 ${perm}`);
  }
  assert.match(manifest, /android:name="\.LocationTrackService"[\s\S]*?android:foregroundServiceType="location"/);
  assert.match(manifest, /android:name="\.VoiceWakeService"[\s\S]*?android:foregroundServiceType="microphone"/);
});

test('人声唤醒服务：能量 VAD + 离线优先系统语音识别，只上传文字不上传音频', () => {
  const src = read('android/src/cn/siliconnomad/pfc/VoiceWakeService.java');
  assert.ok(src.includes('AudioRecord'), '应使用 AudioRecord 做人声能量检测');
  assert.ok(src.includes('SpeechRecognizer.createOnDeviceSpeechRecognizer'), 'Android 12+ 优先设备端离线识别');
  assert.ok(src.includes('EXTRA_PREFER_OFFLINE'), '系统识别声明离线优先');
  assert.ok(src.includes('"voice.segment"'), '上传事件类型应为 voice.segment');
  assert.ok(src.includes('"transcript"') && src.includes('"summary"'));
  // Hub 禁止音频负载字段：源码不应出现这些 payload key
  for (const forbidden of ['"audio"', '"audio_bytes"', '"audio_base64"', '"audioData"']) {
    assert.ok(!src.includes(forbidden), `人声唤醒不得上传音频字段 ${forbidden}`);
  }
  assert.ok(src.includes('FOREGROUND_SERVICE_TYPE_MICROPHONE'), '应以前台麦克风服务运行');
});

test('持续足迹服务：停留心跳 + 出行分段（步行/骑行/驾车）+ 状态持久化', () => {
  const src = read('android/src/cn/siliconnomad/pfc/LocationTrackService.java');
  assert.ok(src.includes('requestLocationUpdates'), '应持续监听定位');
  assert.ok(src.includes('STAY_HEARTBEAT_MS'), '停留应按心跳分段上报');
  assert.ok(src.includes('TRIP_STILL_MS'), '静止判定到达');
  assert.ok(src.includes('"mode"'), '出行事件需带 mode 字段供 Hub 识别 trip');
  assert.ok(src.includes('步行') && src.includes('骑行') && src.includes('驾车'));
  assert.ok(src.includes('"location"'), '事件类型应为 location');
  assert.ok(src.includes('pfc_track_v1'), '状态持久化以便服务重启续接');
  assert.ok(src.includes('FOREGROUND_SERVICE_TYPE_LOCATION'));
  assert.ok(src.includes('LocationManager.GPS_PROVIDER'), '足迹服务只使用 GPS 定位');
  assert.ok(!src.includes('LocationManager.NETWORK_PROVIDER'), '不得使用可能受 VPN 影响的网络定位');
  assert.ok(src.includes('Collector.isEmulator()'), '模拟器不得启动足迹服务');
  assert.ok(src.includes('payload.put("provider", "gps")'), '位置事件应声明 GPS provider');
  assert.ok(src.includes('payload.put("emulator", false)'));
});

test('单点定位：模拟器不采集、只取 GPS，并把 provider/emulator 标识随事件上报', () => {
  const src = read('android/src/cn/siliconnomad/pfc/Collector.java');
  assert.ok(src.includes('static boolean isEmulator()'), '应提供模拟器识别');
  assert.match(src, /if \(isEmulator\(\)\) return null;/);
  assert.ok(src.includes('getLastKnownLocation(LocationManager.GPS_PROVIDER)'), '只读取 GPS 最近位置');
  assert.ok(src.includes('payload.put("provider", "gps")'));
  assert.ok(src.includes('payload.put("emulator", false)'));
  assert.ok(!src.includes('"network"'), '不得使用网络定位');
});

test('采集页提供持续记录开关与 8 项权限体检（新增后台定位/麦克风）', () => {
  const src = read('android/src/cn/siliconnomad/pfc/MainActivity.java').replace(/\r\n/g, '\n');
  assert.ok(src.includes('持续记录足迹') && src.includes('人声唤醒自动转写'));
  assert.ok(src.includes('后台定位') && src.includes('麦克风权限'));
  assert.ok(src.includes('0/8'));
  // 权限弹窗前先记录开启意图，授权回调后才会真正启动服务
  const reqAudio = src.indexOf('requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO)');
  const intentIdx = src.indexOf('AppConfig.setVoiceWakeEnabled(this, true);\n                    requestPermissions');
  assert.ok(intentIdx > 0 && reqAudio > intentIdx);
  const appConfig = read('android/src/cn/siliconnomad/pfc/AppConfig.java');
  assert.ok(appConfig.includes('voiceWakeEnabled'));
  assert.ok(appConfig.includes('locationTrackEnabled'));
});

test('周期采集在足迹服务运行时跳过单点定位避免重复上报', () => {
  const tasks = read('android/src/cn/siliconnomad/pfc/Tasks.java');
  assert.match(tasks, /LocationTrackService\.isRunning\(\) \? null : Collector\.collectLocation\(ctx\)/);
  const boot = read('android/src/cn/siliconnomad/pfc/BootReceiver.java');
  assert.ok(boot.includes('LocationTrackService.start') && boot.includes('VoiceWakeService.start'));
});

test('Android 行程时间轴默认摘要与筛选芯片，并精简解释性小字', () => {
  const src = read('android/src/cn/siliconnomad/pfc/MainActivity.java').replace(/\r\n/g, '\n');
  for (const label of ['摘要', '全部', '行程', '录音', '任务', '健康', '阅读', '电脑']) {
    assert.ok(src.includes(`"${label}"`), `缺少时间轴芯片 ${label}`);
  }
  assert.ok(src.includes('private String tlFilter = "summary"'), '默认筛选应为摘要');
  assert.ok(src.includes('renderDigest') && src.includes('optJSONObject("digest")'), '应渲染 Hub 返回的摘要结构');
  assert.ok(src.includes('截至 ') && src.includes('dateTitle'), '应显示截至时间与精简日期');
  assert.ok(src.includes('matchesTimelineFilter') && src.includes('applyTimelineFilter'));
  const tasks = read('android/src/cn/siliconnomad/pfc/Tasks.java').replace(/\r\n/g, '\n');
  assert.ok(!tasks.includes('Hub 服务正常') && !tasks.includes('当前在线'), '设备在线详情应保持精简');
  for (const oldCopy of [
    '同类连续采样已合并',
    '缺失数据源',
    '合并 ',
    '待确认',
    '点击每一项可跳到',
    '采集范围与隐私',
    '不截屏、不记键鼠',
    'DPAPI',
    'AES-GCM',
    '原生采集 · 离线队列',
    '外置前额叶 · Android 客户端',
  ]) {
    assert.ok(!src.includes(oldCopy), `Android 界面仍残留解释性小字：${oldCopy}`);
  }
});