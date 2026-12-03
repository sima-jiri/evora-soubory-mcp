export default function Home() {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 32, maxWidth: 640 }}>
      <h1>Evora Soubory MCP</h1>
      <p>
        MCP endpoint: <code>/api/mcp</code>. Tento server je určený pro Claude jako vlastní konektor.
      </p>
    </main>
  );
}
