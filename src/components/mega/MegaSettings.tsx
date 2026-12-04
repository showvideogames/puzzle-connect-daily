import * as Dialog from "@radix-ui/react-dialog";
import { Settings, X } from "lucide-react";
import { Switch } from "@/components/ui/switch";

export function MegaSettings({ rainbowAnimated, onRainbowAnimationChange }: {
  rainbowAnimated: boolean;
  onRainbowAnimationChange: (enabled: boolean) => void;
}) {
  return (
    <Dialog.Root>
      <Dialog.Trigger className="icon-btn" aria-label="Settings" title="Settings">
        <Settings aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center p-4">
          <Dialog.Content className="pointer-events-auto max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-lg border bg-background p-6 text-foreground shadow-lg focus:outline-none">
            <div className="mb-4 flex items-center justify-between gap-2">
              <Dialog.Title className="text-lg font-bold">Settings</Dialog.Title>
              <Dialog.Close aria-label="Close settings" className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <X className="h-4 w-4" aria-hidden="true" />
              </Dialog.Close>
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <label htmlFor="mega-rainbow-animation" className="cursor-pointer text-sm font-medium">Rainbow Animation</label>
                <Dialog.Description className="text-xs text-muted-foreground">
                  <span id="mega-rainbow-animation-description">Animate the rainbow on spotted tiles</span>
                </Dialog.Description>
              </div>
              <Switch
                id="mega-rainbow-animation"
                aria-describedby="mega-rainbow-animation-description"
                checked={rainbowAnimated}
                onCheckedChange={onRainbowAnimationChange}
              />
            </div>
            <a className="mt-5 inline-block text-sm underline text-muted-foreground" href="https://www.rainbowcategories.com/privacy">Privacy</a>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
