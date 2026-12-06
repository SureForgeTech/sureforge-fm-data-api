// fmweb-managed: runtime template v27. Keep this file identical to the shipped template.
// Shared by Next and the private preview server, which runs directly in Node.
export const protectiveHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'"
};
