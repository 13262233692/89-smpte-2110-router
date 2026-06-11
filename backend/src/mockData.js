function generateMockSDP({ label, type = 'video', multicast, sourceIp, payloadType = 96, clockRate = 90000 }) {
  if (type === 'video') {
    return `v=0
o=- 12345 67890 IN IP4 ${sourceIp}
s=${label}
c=IN IP4 ${multicast}/32
t=0 0
a=source-filter: incl IN IP4 ${multicast} ${sourceIp}
a=mediaclk:direct=0 rate=${clockRate}
a=ts-refclk:ptp=IEEE1588-2008:00-00-00-00-00-00:0
m=video 5004 RTP/AVP ${payloadType}
c=IN IP4 ${multicast}/32
a=source-filter: incl IN IP4 ${multicast} ${sourceIp}
a=rtpmap:${payloadType} raw/${clockRate}
a=fmtp:${payloadType} sampling=YCbCr-4:2:2; width=1920; height=1080; exactframerate=25/1; depth=10; TP=2110TPN; colorimetry=BT709; PM=2110GPM
a=mediaclk:direct=0 rate=${clockRate}
a=ts-refclk:ptp=IEEE1588-2008:00-00-00-00-00-00:0
`;
  } else {
    return `v=0
o=- 12345 67890 IN IP4 ${sourceIp}
s=${label}-AUDIO
c=IN IP4 ${multicast}/32
t=0 0
a=source-filter: incl IN IP4 ${multicast} ${sourceIp}
m=audio 5006 RTP/AVP ${payloadType}
c=IN IP4 ${multicast}/32
a=source-filter: incl IN IP4 ${multicast} ${sourceIp}
a=rtpmap:${payloadType} L24/48000/8
a=fmtp:${payloadType} channel-order=SMPTE2110.(ST)
`;
  }
}

const MOCK_SOURCES = [
  {
    id: 'cam-01',
    label: 'CAM 01 · 主摄像机',
    description: '一号演播厅主机位',
    format: 'urn:x-nmos:format:video',
    flowId: 'flow-01',
    flowLabel: 'CAM01 Flow',
    sourceId: 'src-01',
    sourceLabel: 'CAM01 Source',
    sdp: {
      raw: generateMockSDP({ label: 'CAM01', type: 'video', multicast: '239.255.10.1', sourceIp: '10.0.1.11', payloadType: 96 }),
      streams: [
        { type: 'video', standard: 'ST 2110-20', multicast: '239.255.10.1', sourceIp: '10.0.1.11', port: 5004, payloadType: 96, encoding: 'raw', clockRate: 90000, channels: 1, video: { sampling: 'YCbCr-4:2:2', width: 1920, height: 1080, depth: 10, exactframerate: '25/1', TP: '2110TPN', colorimetry: 'BT709', PM: '2110GPM' } }
      ]
    }
  },
  {
    id: 'cam-02',
    label: 'CAM 02 · 特写摄像机',
    description: '一号演播厅特写机位',
    format: 'urn:x-nmos:format:video',
    flowId: 'flow-02',
    flowLabel: 'CAM02 Flow',
    sourceId: 'src-02',
    sourceLabel: 'CAM02 Source',
    sdp: {
      raw: generateMockSDP({ label: 'CAM02', type: 'video', multicast: '239.255.10.2', sourceIp: '10.0.1.12', payloadType: 96 }),
      streams: [
        { type: 'video', standard: 'ST 2110-20', multicast: '239.255.10.2', sourceIp: '10.0.1.12', port: 5004, payloadType: 96, encoding: 'raw', clockRate: 90000, channels: 1, video: { sampling: 'YCbCr-4:2:2', width: 1920, height: 1080, depth: 10, exactframerate: '25/1', TP: '2110TPN', colorimetry: 'BT709', PM: '2110GPM' } }
      ]
    }
  },
  {
    id: 'cam-03',
    label: 'CAM 03 · 摇臂摄像机',
    description: '一号演播厅摇臂机位',
    format: 'urn:x-nmos:format:video',
    flowId: 'flow-03',
    flowLabel: 'CAM03 Flow',
    sourceId: 'src-03',
    sourceLabel: 'CAM03 Source',
    sdp: {
      raw: generateMockSDP({ label: 'CAM03', type: 'video', multicast: '239.255.10.3', sourceIp: '10.0.1.13', payloadType: 96 }),
      streams: [
        { type: 'video', standard: 'ST 2110-20', multicast: '239.255.10.3', sourceIp: '10.0.1.13', port: 5004, payloadType: 96, encoding: 'raw', clockRate: 90000, channels: 1, video: { sampling: 'YCbCr-4:2:2', width: 1920, height: 1080, depth: 10, exactframerate: '25/1', TP: '2110TPN', colorimetry: 'BT709', PM: '2110GPM' } }
      ]
    }
  },
  {
    id: 'cam-04',
    label: 'CAM 04 · 反打摄像机',
    description: '一号演播厅反打机位',
    format: 'urn:x-nmos:format:video',
    flowId: 'flow-04',
    flowLabel: 'CAM04 Flow',
    sourceId: 'src-04',
    sourceLabel: 'CAM04 Source',
    sdp: {
      raw: generateMockSDP({ label: 'CAM04', type: 'video', multicast: '239.255.10.4', sourceIp: '10.0.1.14', payloadType: 96 }),
      streams: [
        { type: 'video', standard: 'ST 2110-20', multicast: '239.255.10.4', sourceIp: '10.0.1.14', port: 5004, payloadType: 96, encoding: 'raw', clockRate: 90000, channels: 1, video: { sampling: 'YCbCr-4:2:2', width: 1920, height: 1080, depth: 10, exactframerate: '25/1', TP: '2110TPN', colorimetry: 'BT709', PM: '2110GPM' } }
      ]
    }
  },
  {
    id: 'cam-05',
    label: 'CAM 05 · 顶摄像机',
    description: '一号演播厅顶机位',
    format: 'urn:x-nmos:format:video',
    flowId: 'flow-05',
    flowLabel: 'CAM05 Flow',
    sourceId: 'src-05',
    sourceLabel: 'CAM05 Source',
    sdp: {
      raw: generateMockSDP({ label: 'CAM05', type: 'video', multicast: '239.255.10.5', sourceIp: '10.0.1.15', payloadType: 96 }),
      streams: [
        { type: 'video', standard: 'ST 2110-20', multicast: '239.255.10.5', sourceIp: '10.0.1.15', port: 5004, payloadType: 96, encoding: 'raw', clockRate: 90000, channels: 1, video: { sampling: 'YCbCr-4:2:2', width: 1920, height: 1080, depth: 10, exactframerate: '25/1', TP: '2110TPN', colorimetry: 'BT709', PM: '2110GPM' } }
      ]
    }
  },
  {
    id: 'audio-01',
    label: 'AUD 01 · 主话筒',
    description: '主持人主话筒音频',
    format: 'urn:x-nmos:format:audio',
    flowId: 'flow-a01',
    flowLabel: 'AUD01 Flow',
    sourceId: 'src-a01',
    sourceLabel: 'AUD01 Source',
    sdp: {
      raw: generateMockSDP({ label: 'AUD01', type: 'audio', multicast: '239.255.20.1', sourceIp: '10.0.2.11', payloadType: 97, clockRate: 48000 }),
      streams: [
        { type: 'audio', standard: 'ST 2110-30', multicast: '239.255.20.1', sourceIp: '10.0.2.11', port: 5006, payloadType: 97, encoding: 'L24', clockRate: 48000, channels: 8, audio: { channelOrder: 'SMPTE2110.(ST)' } }
      ]
    }
  }
];

const MOCK_DESTINATIONS = [
  { id: 'mon-01', label: 'MON 01 · 导演监视器', description: '导演主监', format: 'urn:x-nmos:format:video', deviceId: 'dev-mon-01', transport: 'urn:x-nmos:transport:rtp' },
  { id: 'mon-02', label: 'MON 02 · 技术监视器', description: '技术区监看', format: 'urn:x-nmos:format:video', deviceId: 'dev-mon-02', transport: 'urn:x-nmos:transport:rtp' },
  { id: 'mon-03', label: 'MON 03 · 播出监视器', description: '播出备监', format: 'urn:x-nmos:format:video', deviceId: 'dev-mon-03', transport: 'urn:x-nmos:transport:rtp' },
  { id: 'mon-04', label: 'MON 04 · 导播辅助监', description: '导播辅助监视器', format: 'urn:x-nmos:format:video', deviceId: 'dev-mon-04', transport: 'urn:x-nmos:transport:rtp' },
  { id: 'mon-05', label: 'MON 05 · 大屏预览', description: '演播室大屏预览', format: 'urn:x-nmos:format:video', deviceId: 'dev-mon-05', transport: 'urn:x-nmos:transport:rtp' },
  { id: 'mon-06', label: 'MON 06 · 返送监', description: '主持人返送', format: 'urn:x-nmos:format:video', deviceId: 'dev-mon-06', transport: 'urn:x-nmos:transport:rtp' },
  { id: 'mon-07', label: 'MON 07 · PGM 录机', description: 'PGM 录制通道', format: 'urn:x-nmos:format:video', deviceId: 'dev-mon-07', transport: 'urn:x-nmos:transport:rtp' },
  { id: 'mon-08', label: 'MON 08 · PVW 预监', description: '预监输出', format: 'urn:x-nmos:format:video', deviceId: 'dev-mon-08', transport: 'urn:x-nmos:transport:rtp' }
];

export function loadMockData() {
  return {
    sources: JSON.parse(JSON.stringify(MOCK_SOURCES)),
    destinations: JSON.parse(JSON.stringify(MOCK_DESTINATIONS))
  };
}

export { MOCK_SOURCES, MOCK_DESTINATIONS };
export default loadMockData;
