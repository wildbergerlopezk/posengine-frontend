const isDesktopBuild = process.env.POSENGINE_DESKTOP_BUILD === '1';

/** @type {import('next').NextConfig} */
const nextConfig = isDesktopBuild
  ? {
      output: 'export',
      trailingSlash: true,
      images: { unoptimized: true },
    }
  : {};

export default nextConfig;
