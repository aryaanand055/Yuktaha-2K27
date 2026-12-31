import QrScanner from 'qr-scanner';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { post } from '../api.js';
import { useTitle } from '../hooks.jsx';
import { Field, formData } from '../ui.jsx';

// Reads most of the picture. By default only the middle is read, which misses passes held close.
const scanArea = (v) => {
  const size = Math.round(Math.min(v.videoWidth, v.videoHeight) * 0.92);
  return { x: Math.round((v.videoWidth - size) / 2), y: Math.round((v.videoHeight - size) / 2), width: size, height: size, downScaledWidth: 500, downScaledHeight: 500 };
};

export default function CheckIn() {
  useTitle('Check in');
  const { slug } = useParams();
  const video = useRef(null);
  const last = useRef({});
  const [result, setResult] = useState(null);
  const [camera, setCamera] = useState('starting');

  const submit = useCallback(async (code, scanned) => {
    // The camera reads the same pass many times a second.
    if (last.current.code === code && Date.now() - last.current.at < 4000) return;
    last.current = { code, at: Date.now() };
    try {
      const r = await post('/staff/checkin', { event: slug, code, scanned });
      setResult({ tone: r.already ? 'warn' : 'good', title: r.already ? `${r.name} was already checked in` : `${r.name} is checked in`, detail: [r.round, r.teamName, r.college].filter(Boolean).join(', ') });
    } catch (err) {
      setResult({ tone: 'bad', title: err.message });
    }
  }, [slug]);

  useEffect(() => {
    const scanner = new QrScanner(video.current, (r) => submit(r.data, true), { preferredCamera: 'environment', maxScansPerSecond: 8, highlightScanRegion: true, calculateScanRegion: scanArea });
    scanner.start().then(() => setCamera('on'), () => setCamera('off'));
    return () => scanner.destroy();
  }, [submit]);

  return (
    <div className="wrap checkin">
      <p><Link to={`/staff/events/${slug}`}>Back to the event</Link></p>
      <h1>Check in</h1>
      <div className={`scan-result ${result?.tone ?? ''}`} role="status">
        <strong>{result?.title ?? 'Point the camera at a pass'}</strong>
        {result?.detail && <span>{result.detail}</span>}
      </div>
      <video ref={video} muted playsInline hidden={camera === 'off'} />
      {camera === 'off' && <p>The camera is not available. Allow camera access in your browser, or type the ID below.</p>}
      <form onSubmit={(e) => { const f = e.currentTarget; const { code } = formData(e); last.current = {}; submit(code, false); f.reset(); }}>
        <Field label="Or check their college ID and type their Yuktaha ID" name="code" autoCapitalize="characters" autoComplete="off" placeholder="YUK2K270001" required />
        <button className="button">Check in</button>
      </form>
    </div>
  );
}
