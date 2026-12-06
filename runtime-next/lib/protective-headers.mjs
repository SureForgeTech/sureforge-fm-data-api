// fmweb-managed: runtime template v26. Keep this file identical to the shipped template.
// Shared by Next and the private preview server, which runs directly in Node.
export const protectiveHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'"
};
