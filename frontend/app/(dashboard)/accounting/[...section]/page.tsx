import AccountingSectionRouter from "@/components/accounting/AccountingSectionRouter";

interface Props {
  params: Promise<{
    section?: string[];
  }>;
}

export default async function AccountingDynamicSectionPage({ params }: Props) {
  const resolved = await params;
  const sections = resolved.section || [];
  const key = sections.join("/") || sections[0] || "dashboard";
  return <AccountingSectionRouter sectionKey={key} />;
}