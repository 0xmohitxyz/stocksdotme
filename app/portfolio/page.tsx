import { PortfolioView } from "@/components/PortfolioView";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata = { title: "Portfolio" };

export default function PortfolioPage() {
  return <PortfolioView />;
}
