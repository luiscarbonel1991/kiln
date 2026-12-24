import type { Icon, IconProps } from "@phosphor-icons/react";
import { ArrowDownIcon as ArrowDown } from "@phosphor-icons/react/dist/ssr/ArrowDown";
import { ArrowLeftIcon as ArrowLeft } from "@phosphor-icons/react/dist/ssr/ArrowLeft";
import { ArrowRightIcon as ArrowRight } from "@phosphor-icons/react/dist/ssr/ArrowRight";
import { ArrowUpIcon as ArrowUp } from "@phosphor-icons/react/dist/ssr/ArrowUp";
import { ArrowUpRightIcon as ArrowUpRight } from "@phosphor-icons/react/dist/ssr/ArrowUpRight";
import { CaretDownIcon as CaretDown } from "@phosphor-icons/react/dist/ssr/CaretDown";
import { CaretLeftIcon as CaretLeft } from "@phosphor-icons/react/dist/ssr/CaretLeft";
import { CaretRightIcon as CaretRight } from "@phosphor-icons/react/dist/ssr/CaretRight";
import { CaretUpIcon as CaretUp } from "@phosphor-icons/react/dist/ssr/CaretUp";
import { ChatCircleIcon as ChatCircle } from "@phosphor-icons/react/dist/ssr/ChatCircle";
import { CheckIcon as Check } from "@phosphor-icons/react/dist/ssr/Check";
import { CheckCircleIcon as CheckCircle } from "@phosphor-icons/react/dist/ssr/CheckCircle";
import { CircleNotchIcon as CircleNotch } from "@phosphor-icons/react/dist/ssr/CircleNotch";
import { CornersOutIcon as CornersOut } from "@phosphor-icons/react/dist/ssr/CornersOut";
import { DotsThreeIcon as DotsThree } from "@phosphor-icons/react/dist/ssr/DotsThree";
import { DownloadSimpleIcon as DownloadSimple } from "@phosphor-icons/react/dist/ssr/DownloadSimple";
import { EyeSlashIcon as EyeSlash } from "@phosphor-icons/react/dist/ssr/EyeSlash";
import { HeartIcon as Heart } from "@phosphor-icons/react/dist/ssr/Heart";
import { LockIcon as Lock } from "@phosphor-icons/react/dist/ssr/Lock";
import { LockOpenIcon as LockOpen } from "@phosphor-icons/react/dist/ssr/LockOpen";
import { PaletteIcon as Palette } from "@phosphor-icons/react/dist/ssr/Palette";
import { PencilSimpleIcon as PencilSimple } from "@phosphor-icons/react/dist/ssr/PencilSimple";
import { PlayIcon as Play } from "@phosphor-icons/react/dist/ssr/Play";
import { PlusIcon as Plus } from "@phosphor-icons/react/dist/ssr/Plus";
import { ProhibitIcon as Prohibit } from "@phosphor-icons/react/dist/ssr/Prohibit";
import { SignOutIcon as SignOut } from "@phosphor-icons/react/dist/ssr/SignOut";
import { SlidersHorizontalIcon as SlidersHorizontal } from "@phosphor-icons/react/dist/ssr/SlidersHorizontal";
import { StarIcon as Star } from "@phosphor-icons/react/dist/ssr/Star";
import { StopIcon as Stop } from "@phosphor-icons/react/dist/ssr/Stop";
import { StorefrontIcon as Storefront } from "@phosphor-icons/react/dist/ssr/Storefront";
import { TrashIcon as Trash } from "@phosphor-icons/react/dist/ssr/Trash";
import { UploadSimpleIcon as UploadSimple } from "@phosphor-icons/react/dist/ssr/UploadSimple";
import { WarningIcon as Warning } from "@phosphor-icons/react/dist/ssr/Warning";
import { WarningCircleIcon as WarningCircle } from "@phosphor-icons/react/dist/ssr/WarningCircle";
import { XIcon as X } from "@phosphor-icons/react/dist/ssr/X";
import { cn } from "@/lib/utils";

// Every icon the app draws, and the only file that names the icon library.
// An icon stands where a word does not fit, never beside a word that says the
// same (DESIGN.md, Icons). Each is imported alone and from the library's
// server build, so a page carries only what it draws and a Server Component
// can draw it.

// Bold holds its line at the 10 to 16px these are drawn at. A screen reader
// skips an icon, since its control carries the name, unless it is given a name
// of its own.
function drawn(Glyph: Icon) {
  return function DrawnIcon({ weight = "bold", ...props }: IconProps) {
    const named = Boolean(props["aria-label"]);
    return (
      <Glyph
        weight={weight}
        role={named ? "img" : undefined}
        aria-hidden={named ? undefined : true}
        {...props}
      />
    );
  };
}

export const ArrowDownIcon = drawn(ArrowDown);
export const ArrowLeftIcon = drawn(ArrowLeft);
export const ArrowRightIcon = drawn(ArrowRight);
export const ArrowUpIcon = drawn(ArrowUp);
export const ArrowUpRightIcon = drawn(ArrowUpRight);
export const CaretDownIcon = drawn(CaretDown);
export const CaretLeftIcon = drawn(CaretLeft);
export const CaretRightIcon = drawn(CaretRight);
export const CaretUpIcon = drawn(CaretUp);
export const ChatCircleIcon = drawn(ChatCircle);
export const CheckCircleIcon = drawn(CheckCircle);
export const CheckIcon = drawn(Check);
export const CornersOutIcon = drawn(CornersOut);
export const DotsThreeIcon = drawn(DotsThree);
export const DownloadSimpleIcon = drawn(DownloadSimple);
export const EyeSlashIcon = drawn(EyeSlash);
export const HeartIcon = drawn(Heart);
export const LockIcon = drawn(Lock);
export const LockOpenIcon = drawn(LockOpen);
export const PaletteIcon = drawn(Palette);
export const PencilSimpleIcon = drawn(PencilSimple);
export const PlayIcon = drawn(Play);
export const PlusIcon = drawn(Plus);
export const ProhibitIcon = drawn(Prohibit);
export const SignOutIcon = drawn(SignOut);
export const SlidersHorizontalIcon = drawn(SlidersHorizontal);
export const StarIcon = drawn(Star);
export const StopIcon = drawn(Stop);
export const StorefrontIcon = drawn(Storefront);
export const TrashIcon = drawn(Trash);
export const UploadSimpleIcon = drawn(UploadSimple);
export const WarningCircleIcon = drawn(WarningCircle);
export const WarningIcon = drawn(Warning);
export const XIcon = drawn(X);

const Turning = drawn(CircleNotch);

// Work under way, on the control that started it.
export function Spinner({ className, ...props }: IconProps) {
  return <Turning className={cn("animate-spin", className)} {...props} />;
}
