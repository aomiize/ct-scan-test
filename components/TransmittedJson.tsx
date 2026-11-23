'use client';

import { useState } from 'react';
import type { Analysis } from '@/lib/analysis';
import { copyText, downloadText } from '@/lib/download';
import { deriveIndices, EDGE_FIELD_INFO, EDGE_FIELDS, QC_FIELD_INFO, QC_FIELDS } from '@/lib/edge';
import { levelName } from '@/lib/quality';

function Block({ title, sub, value, file, extra }: { title: string; sub: string; value: unknown; file: string; extra?: React.ReactNode }) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const [copied, setCopied] = useState(false);
  return (
    <section className="panel">
      <div className="panel-head">
        <div><h3>{title}</h3><p>{sub}</p></div>
        <div className="row">
          {extra}
          <button type="button" className="btn small" onClick={async () => { if (await copyText(text)) { setCopied(true); setTimeout(() => setCopied(false), 1400); } }}>{copied ? 'Copied' : 'Copy'}</button>
          <button type="button" className="btn small" onClick={() => downloadText(text, file, 'application/json')}>Download</button>
        </div>
      </div>
      <pre className="code">{text}</pre>
    </section>
  );
}

const fmt = (v: number | null) => (v == null ? '—' : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : String(v));

export default function TransmittedJson({ a }: { a: Analysis }) {
  if (!a.payload) return <div className="page"><p className="empty">Open a CT volume to begin.</p></div>;
  const ref = a.payload.case_ref;
  const sent = a.report?.source === 'llm' ? a.report : null;
  const edge = sent?.transmitted ?? a.edge;
  const check = a.edgeCheck;
  const range = a.edgeRange;
  const q = a.quality;

  return (
    <div className="page">
      <p className="banner">
        Only the numbers below leave this device: eight measurements and four quality codes. They are checked against a fixed whitelist in the
        browser and again on the server before the language model is called; a payload with any other field, any value that is not a number, or
        a quality code outside its fixed set is blocked. CT images, masks, file names, patient details and DICOM tags never leave the device.
      </p>

      {!edge ? (
        <section className="panel"><p className="empty">Run or load a segmentation to produce the payload.</p></section>
      ) : (
        <>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h3>De-identified biomarkers (8 measurements)</h3>
                <p>
                  {range ? `Analysed range: ${q?.coverage.label ?? ''}, axial slices ${range.kMin + 1}–${range.kMax + 1}` : ''}
                </p>
              </div>
              <div className="row">
                {check?.ok ? (
                  <span className="pill ok">✓ whitelist passed · {check.bytes} bytes</span>
                ) : check ? (
                  <span className="pill bad" title={check.errors.join('\n')}>✕ blocked: {check.errors[0]}</span>
                ) : null}
              </div>
            </div>
            <div className="scroll-x">
              <table className="m">
                <thead><tr><th>Field</th><th style={{ textAlign: 'left' }}>Meaning</th><th>Value (sent)</th><th>Unit</th><th>Same in cm³ / cm</th></tr></thead>
                <tbody>
                  {EDGE_FIELDS.map((k) => (
                    <tr key={k}>
                      <td className="mono">{k}</td>
                      <td style={{ textAlign: 'left', fontFamily: 'var(--sans)' }}>{EDGE_FIELD_INFO[k].label}</td>
                      <td>{fmt(edge[k])}</td>
                      <td>{EDGE_FIELD_INFO[k].unit}</td>
                      <td><small>{edge[k] == null ? '' : k.endsWith('_mm3') ? `${(edge[k]! / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} cm³` : k === 'body_height_mm' ? `${(edge[k]! / 10).toFixed(1)} cm` : ''}</small></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {range?.source !== 'vertebrae' && (
              <p className="banner warn" style={{ marginTop: 8 }}>
                T12 and L4 were not both found, so volumes and height cover every slice with tissue labels ({q?.coverage.label}). The report names
                this range instead of T12–L4. Run segmentation with AUTO_L3=1 and TotalSegmentator installed on the edge device to find the vertebrae.
              </p>
            )}
          </section>

          {q && (
            <section className="panel">
              <div className="panel-head">
                <div><h3>Quality checks (4 codes sent)</h3><p>Run before the payload is built. A failed check disables the measurements that depend on it.</p></div>
                <div className="row">
                  {q.hu.ok && q.spacing.status === 1 && q.coverage.expected ? <span className="pill ok">✓ all checks passed</span> : <span className="pill bad">! {q.disabled.length ? `${q.disabled.length} measurements disabled` : 'check the range'}</span>}
                </div>
              </div>
              <div className="scroll-x">
                <table className="m">
                  <thead><tr><th>Check</th><th style={{ textAlign: 'left' }}>Result</th><th>Code sent</th></tr></thead>
                  <tbody>
                    <tr><td>Hounsfield units</td><td style={{ textAlign: 'left', fontFamily: 'var(--sans)' }}>{q.hu.ok ? '✓ ' : '✕ '}{q.hu.reason}</td><td className="mono">hu_calibrated = {edge.hu_calibrated}</td></tr>
                    <tr><td>Voxel spacing</td><td style={{ textAlign: 'left', fontFamily: 'var(--sans)' }}>{q.spacing.status === 1 ? '✓ ' : q.spacing.status === 2 ? '! ' : '✕ '}{q.spacing.reason}</td><td className="mono">spacing_status = {edge.spacing_status}</td></tr>
                    <tr><td>Vertebral coverage</td><td style={{ textAlign: 'left', fontFamily: 'var(--sans)' }}>{q.coverage.expected ? '✓ ' : '! '}{q.coverage.reason}</td><td className="mono">{levelName(edge.range_top_level) ?? '0'} – {levelName(edge.range_bottom_level) ?? '0'}</td></tr>
                  </tbody>
                </table>
              </div>
              {q.disabled.length > 0 && (
                <p className="banner warn" style={{ marginTop: 8 }}>
                  Not sent (null): {q.disabled.map((d) => `${EDGE_FIELD_INFO[d.field as keyof typeof EDGE_FIELD_INFO]?.label ?? d.field} — ${d.reason}`).join('; ')}.
                </p>
              )}
              <p className="small" style={{ marginTop: 8 }}>{QC_FIELDS.map((k) => `${k}: ${QC_FIELD_INFO[k]}`).join(' · ')}</p>
            </section>
          )}

          <Block
            title={sent ? 'Payload (as sent)' : 'Payload'}
            sub={sent ? `Sent to ${sent.model} at ${new Date(sent.generatedAt).toLocaleString()}` : a.llm?.configured ? 'Will be sent when you generate a report' : 'No language model configured; nothing is sent'}
            value={edge}
            file={`${ref}_edge_payload.json`}
          />
          <Block
            title="Derived indices"
            sub="Computed from the eight measurements at the prompt stage. They add no new information about the patient."
            value={deriveIndices(edge)}
            file={`${ref}_derived.json`}
          />
        </>
      )}

      {sent?.request ? (
        <Block title="Language model request" sub={`OpenAI-compatible chat completion · prompt SHA-256 ${sent.promptSha256}`} value={sent.request} file={`${ref}_llm_request.json`} />
      ) : null}
      {sent?.rawResponse ? <Block title="Raw model response" sub={`${sent.latencyMs} ms`} value={sent.rawResponse} file={`${ref}_llm_response.txt`} /> : null}
      {a.signature ? <Block title="Signature receipt" sub="Returned by the server after signing" value={a.signature} file={`${ref}_signature.json`} /> : null}

      <Block
        title="Local metrics (not transmitted)"
        sub="Full measurements used by the viewer, the rule-based draft and the signed record. They stay on this device."
        value={a.payload}
        file={`${ref}_local_metrics.json`}
      />
    </div>
  );
}
