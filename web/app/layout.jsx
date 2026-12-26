import './globals.css';

export const metadata = {
  title: 'AgentRoom — Virtual Office',
  description: 'A living virtual office for your AI team.',
};

export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}
