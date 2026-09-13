import { notFound } from "next/navigation";
import { stockBySymbol } from "@/lib/stocks";
import { BuyForm } from "@/components/BuyForm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function BuyPage({ params }: { params: Promise<{ stock: string }> }) {
  const { stock: slug } = await params;
  const stock = stockBySymbol(slug);
  if (!stock) notFound();

  return (
    <BuyForm
      stockId={stock.id}
      symbol={stock.symbol}
      name={stock.name}
      slippageBps={stock.slippageBps}
    />
  );
}
