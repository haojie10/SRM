/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#EA5504',
          hover: '#D14900',
          light: '#FFF3EC',
          soft: '#FFE4D4',
        },
        canvas: '#F6F7FB',
        monday: {
          green: '#00C875',
          yellow: '#FDAB3D',
          red: '#E2445C',
          blue: '#0073EA',
          gray: '#C4C4C4',
          idle: '#E6E9EF',
        },
      },
      fontFamily: {
        sans: ['"Inter"', '"PingFang SC"', '"Microsoft YaHei"', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
}
