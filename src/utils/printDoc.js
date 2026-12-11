export function printElementNode(node) {
  if (!node || typeof document === 'undefined') return;

  const existing = document.getElementById('gp-print-portal');
  if (existing) existing.remove();

  const portal = document.createElement('div');
  portal.id = 'gp-print-portal';
  portal.className = 'print-portal';
  portal.appendChild(node.cloneNode(true));
  document.body.appendChild(portal);
  document.body.classList.add('printing-active');

  const cleanup = () => {
    document.body.classList.remove('printing-active');
    const el = document.getElementById('gp-print-portal');
    if (el) el.remove();
    window.removeEventListener('afterprint', cleanup);
  };

  window.addEventListener('afterprint', cleanup);
  window.print();
}
