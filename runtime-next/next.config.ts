// fmweb-managed: runtime template v26. Keep this file identical to the shipped template.
import { protectiveHeaders } from './lib/protective-headers.mjs';

// Generated apps transpile their copy of the shared source package directly.
export default {
  transpilePackages: ['@fmweb/shared'],
  poweredByHeader: false,
  async headers() {
    return [{
      source: '/:path*',
      headers: Object.entries(protectiveHeaders).map(([key, value]) => ({ key, value }))
    }];
  }
};
