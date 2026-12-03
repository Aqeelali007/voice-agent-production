import { requireOrg } from "@/server/tenancy";

import { UiKitExamples } from "./ui-kit-examples";
import { UiKitFoundations } from "./ui-kit-foundations";

export async function ProtectedUiKit() {
  await requireOrg();

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 pb-16 md:pb-6">
      <UiKitFoundations />
      <UiKitExamples />
    </div>
  );
}
