import { notFound } from "next/navigation";
import { STOCKS, stockBySymbol } from "@/lib/stocks";
import { BuyForm } from "@/components/BuyForm";

export const runtime = "nodejs";

/**
 * The deliverable stocks are a fixed, short list, so unknown symbols are
 * rejected by the ROUTER rather than by the page.
 *
 * That distinction matters more than it looks. With a dynamic route, `notFound()`
 * runs during render — and the layout's client components have already begun
 * streaming by then, so the response headers are gone and Next can only render
 * 404 content under a 200 status. A crawler, a monitor, or a smoke test sees
 * success on a page that says "not found".
 *
 * Declaring the params and turning off `dynamicParams` moves the decision ahead
 * of the render, which produces a real 404. The page keeps working for live
 * data because prices are fetched client-side by `BuyForm`, not here.
 */
export const dynamicParams = false;

export function generateStaticParams() {
  return STOCKS.map((s) => ({ stock: s.symbol.toLowerCase() }));
}

export default async function BuyPage({ params }: { params: Promise<{ stock: string }> }) {
  const { stock: slug } = await params;
  const stock = stockBySymbol(slug);
  // Unreachable while `dynamicParams` is false, but kept so the page is still
  // correct if someone turns that back on.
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
