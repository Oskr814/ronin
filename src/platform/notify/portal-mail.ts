// What the portal's emails share (#114): the sender's name and the simple
// HTML with inline styles that email clients render. The portal's own
// emails (domains/portal/mail.ts) and Novedades' (domains/deploys) use it.

export const PORTAL_FROM_NAME = 'ronin · Pedidos de ajustes';

export const esc = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function portalMailHtml(paragraphs: string[], button: { label: string; url: string }, portalUrl: string): string {
  return `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;max-width:560px;color:#1C2236;font-size:15px;line-height:1.5">
${paragraphs.map((p) => `<p style="margin:0 0 12px">${p}</p>`).join('\n')}
<p style="margin:18px 0"><a href="${esc(button.url)}" style="background:#1C2236;color:#ffffff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block">${esc(button.label)}</a></p>
<p style="margin:18px 0 0;color:#686F82;font-size:12.5px;border-top:1px solid #D9DCE1;padding-top:10px">Pedidos de ajustes · ${esc(portalUrl.replace(/^https?:\/\//, ''))}</p>
</div>`;
}
