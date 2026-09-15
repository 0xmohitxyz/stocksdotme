import { StockPicker } from "@/components/StockPicker";
import { listStocksWithPrices } from "@/lib/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata = { title: "Buy a stock" };

export default async function BuyPage() {
  const stocks = await listStocksWithPrices().catch(() => []);
  return <StockPicker stocks={stocks} />;
}
