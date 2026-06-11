const SDP_REGEX = {
  origin: /^o=(\S+)\s+(\S+)\s+(\S+)\s+IN\s+IP4\s+(\S+)$/m,
  sessionName: /^s=(.+)$/m,
  connection: /^c=IN\s+IP4\s+(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?:\/(\d+))?/m,
  mediaLine: /^m=(video|audio)\s+(\d+)\s+RTP\/(SDP|AVP|AVPF)\s+([\d\s]+)$/gm,
  sourceFilter: /^a=source-filter:(\w+)\s+IN\s+IP4\s+(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\s+([\d\.\s]+)$/gm,
  rtpmap: /^a=rtpmap:(\d+)\s+([\w-]+)\/(\d+)(?:\/(\d+))?$/gm,
  fmtp: /^a=fmtp:(\d+)\s+(.+)$/gm,
  fmtp2110_20: /(?:^|;\s*)(?:sampling|width|height|exactframerate|TP|colorimetry|depth|PM)=(?:"([^"]+)"|([^;]+))/g,
  fmtp2110_30: /(?:^|;\s*)(?:channel-order|encoding-name|SDP)=(?:"([^"]+)"|([^;]+))/g,
  mediaclk: /^a=mediaclk:(.+)$/m,
  tsRefclk: /^a=ts-refclk:(.+)$/m
};

function parseFmtpParams(fmtpLine) {
  const params = {};
  const pairs = fmtpLine.split(/\s*;\s*/);
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const key = pair.slice(0, idx).trim();
      let val = pair.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      params[key] = val;
    }
  }
  return params;
}

function parseSDP(sdpText) {
  const result = {
    origin: null,
    sessionName: null,
    multicast: null,
    media: []
  };

  const originMatch = sdpText.match(SDP_REGEX.origin);
  if (originMatch) {
    result.origin = {
      username: originMatch[1],
      sessionId: originMatch[2],
      sessionVersion: originMatch[3],
      unicastAddress: originMatch[4]
    };
  }

  const sessionMatch = sdpText.match(SDP_REGEX.sessionName);
  if (sessionMatch) {
    result.sessionName = sessionMatch[1];
  }

  const connMatch = sdpText.match(SDP_REGEX.connection);
  if (connMatch) {
    result.multicast = connMatch[1];
  }

  let m;
  SDP_REGEX.mediaLine.lastIndex = 0;
  const mediaSections = [];
  while ((m = SDP_REGEX.mediaLine.exec(sdpText)) !== null) {
    mediaSections.push({
      type: m[1],
      port: parseInt(m[2], 10),
      transport: m[3],
      payloadTypes: m[4].trim().split(/\s+/).map(Number),
      rawIndex: m.index,
      rawLength: m[0].length
    });
  }

  const blocks = sdpText.split(/^m=/m).slice(1);
  for (let i = 0; i < mediaSections.length && i < blocks.length; i++) {
    const section = mediaSections[i];
    const blockText = 'm=' + blocks[i];
    const media = {
      type: section.type,
      port: section.port,
      transport: section.transport,
      payloadTypes: section.payloadTypes,
      multicast: null,
      sourceIp: null,
      payloads: {},
      mediaclk: null,
      tsRefclk: null,
      standard: null
    };

    const conn = blockText.match(SDP_REGEX.connection);
    if (conn) {
      media.multicast = conn[1];
    } else if (result.multicast) {
      media.multicast = result.multicast;
    }

    SDP_REGEX.sourceFilter.lastIndex = 0;
    const sf = SDP_REGEX.sourceFilter.exec(blockText);
    if (sf) {
      media.sourceIp = sf[3].split(/\s+/)[0];
    }

    SDP_REGEX.rtpmap.lastIndex = 0;
    const rtpmapMap = {};
    while ((m = SDP_REGEX.rtpmap.exec(blockText)) !== null) {
      const pt = parseInt(m[1], 10);
      rtpmapMap[pt] = {
        encoding: m[2],
        clockRate: parseInt(m[3], 10),
        channels: m[4] ? parseInt(m[4], 10) : 1
      };
    }

    SDP_REGEX.fmtp.lastIndex = 0;
    const fmtpMap = {};
    while ((m = SDP_REGEX.fmtp.exec(blockText)) !== null) {
      const pt = parseInt(m[1], 10);
      fmtpMap[pt] = parseFmtpParams(m[2]);
    }

    for (const pt of section.payloadTypes) {
      const payload = {
        pt,
        encoding: rtpmapMap[pt]?.encoding || null,
        clockRate: rtpmapMap[pt]?.clockRate || null,
        channels: rtpmapMap[pt]?.channels || 1,
        params: fmtpMap[pt] || {}
      };

      if (section.type === 'video') {
        const p = payload.params;
        if (p.TP || p.sampling || p.width || p.height) {
          media.standard = 'ST 2110-20';
          payload.standard = 'ST 2110-20';
          payload.video = {
            sampling: p.sampling || 'YCbCr-4:2:2',
            width: p.width ? parseInt(p.width, 10) : null,
            height: p.height ? parseInt(p.height, 10) : null,
            depth: p.depth ? parseInt(p.depth, 10) : 10,
            exactframerate: p.exactframerate || null,
            TP: p.TP || null,
            colorimetry: p.colorimetry || null,
            PM: p.PM || null
          };
        }
      } else if (section.type === 'audio') {
        const p = payload.params;
        if (p['channel-order'] || payload.encoding === 'L24' || payload.encoding === 'L16' || p.SDP) {
          media.standard = 'ST 2110-30';
          payload.standard = 'ST 2110-30';
          payload.audio = {
            channelOrder: p['channel-order'] || null,
            SDP: p.SDP || null
          };
        }
      }

      media.payloads[pt] = payload;
    }

    const clk = blockText.match(SDP_REGEX.mediaclk);
    if (clk) media.mediaclk = clk[1];

    const ts = blockText.match(SDP_REGEX.tsRefclk);
    if (ts) media.tsRefclk = ts[1];

    result.media.push(media);
  }

  return result;
}

function extract2110Streams(parsedSDP) {
  const streams = [];
  for (const media of parsedSDP.media) {
    for (const pt of Object.keys(media.payloads)) {
      const payload = media.payloads[pt];
      if (payload.standard && (payload.standard === 'ST 2110-20' || payload.standard === 'ST 2110-30')) {
        streams.push({
          type: media.type,
          standard: payload.standard,
          multicast: media.multicast,
          sourceIp: media.sourceIp,
          port: media.port,
          payloadType: parseInt(pt, 10),
          encoding: payload.encoding,
          clockRate: payload.clockRate,
          channels: payload.channels,
          video: payload.video || null,
          audio: payload.audio || null,
          mediaclk: media.mediaclk,
          tsRefclk: media.tsRefclk
        });
      }
    }
  }
  return streams;
}

export { parseSDP, extract2110Streams, parseFmtpParams };
export default { parseSDP, extract2110Streams };
