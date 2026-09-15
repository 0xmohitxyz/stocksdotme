import { PortfolioView } from "@/components/PortfolioView";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Your portfolio — stocks.me",
};

export default function PortfolioPage() {
  return <PortfolioView />;
}
