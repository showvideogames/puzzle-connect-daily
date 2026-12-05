import { lazy, Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, createRoutesFromElements, Outlet, Route, RouterProvider } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import Index from "./pages/Index.tsx";
import Admin from "./pages/Admin.tsx";
import Archive from "./pages/Archive.tsx";
import ArchivePuzzle from "./pages/ArchivePuzzle.tsx";
import BetaLibrary from "./pages/BetaLibrary.tsx";
import BetaPuzzle from "./pages/BetaPuzzle.tsx";
import CreatePuzzle from "./pages/CreatePuzzle.tsx";
import CustomPuzzle from "./pages/CustomPuzzle.tsx";
import CreatorProfilePage from "./pages/CreatorProfile.tsx";
import { MiniDaily, MiniArchivePuzzle } from "./pages/Mini.tsx";
import MiniArchive from "./pages/MiniArchive.tsx";
import Favorites from "./pages/Favorites.tsx";
import AuthCallback from "./pages/AuthCallback.tsx";
import Privacy from "./pages/Privacy.tsx";
import Terms from "./pages/Terms.tsx";
import HowToPlay from "./pages/HowToPlay.tsx";
import NotFound from "./pages/NotFound.tsx";
import { OnboardingGate } from "@/components/OnboardingGate";
import { AppIconSync } from "@/components/AppIconSync";
import { socialBetaOn } from "@/components/social/socialFlag";
import { communityPuzzlesOn } from "@/lib/communityFlag";
import { megaArchiveOn, megaRoomCodesOn, megaRouteOn } from "@/lib/mega/megaFlag";

// Dev-only visual fixtures. import.meta.env.DEV is statically false in a
// production build, so this lazy import (and the whole fixture module) is
// removed from the bundle.
const CommunityFixtures = import.meta.env.DEV ? lazy(() => import("./dev/CommunityFixtures.tsx")) : null;
const MiniFixtures = import.meta.env.DEV ? lazy(() => import("./dev/MiniFixtures.tsx")) : null;
const LuckyBotFixtures = import.meta.env.DEV ? lazy(() => import("./dev/LuckyBotFixtures.tsx")) : null;

// Friends and Groups beta. Off, these routes don't exist and nothing of them
// loads; on, they stay in their own chunks.
const Friends = socialBetaOn() ? lazy(() => import("./pages/Friends.tsx")) : null;
const Join = socialBetaOn() ? lazy(() => import("./pages/Join.tsx")) : null;

// Community Puzzles preview (lib/communityFlag.ts). Off, the route does not
// exist and the page is not in any chunk a player loads.
const Community = communityPuzzlesOn() ? lazy(() => import("./pages/Community.tsx")) : null;
// The signed-in creator's own puzzles (covers and listing need Community on; Open and Copy Link don't).
const MyPuzzles = lazy(() => import("./pages/MyPuzzles.tsx"));
// Its private admin curation page, under the same flag.
const AdminCommunity = communityPuzzlesOn() ? lazy(() => import("./pages/AdminCommunity.tsx")) : null;
// Mega Categories 8×8 with co-op rooms (lib/mega/megaFlag.ts): on only where
// VITE_MEGA_ROUTE is "on" and the 0016 mega room store is applied.
const Mega = megaRouteOn() ? lazy(() => import("./pages/Mega.tsx")) : null;
const MegaJoinRoom = megaRoomCodesOn() ? lazy(() => import("./pages/MegaJoinRoom.tsx")) : null;
const MegaArchive = megaArchiveOn() ? lazy(() => import("./pages/MegaArchive.tsx")) : null;

const queryClient = new QueryClient();

const router = createBrowserRouter(createRoutesFromElements(
  <Route element={<><AppIconSync /><OnboardingGate><Outlet /></OnboardingGate></>}>
          <Route path="/" element={<Index />} />
          <Route path="/admin" element={<Admin />} />
          {AdminCommunity && (
            <Route path="/admin/community" element={<Suspense fallback={null}><AdminCommunity /></Suspense>} />
          )}
          <Route path="/archive" element={<Archive />} />
          <Route path="/archive/:puzzleId" element={<ArchivePuzzle />} />
          {/* Legacy free-puzzle URLs (old shared/bookmarked links) now render
              the exact same shared archived-puzzle page — there is no
              separate FreePuzzle component anymore. New navigation (Archive's
              Free Puzzles cards) links straight to /archive/:puzzleId. */}
          <Route path="/free/:puzzleId" element={<ArchivePuzzle />} />
          {/* Mini 3×3 — the sibling Daily. Same page components as "/" and
              /archive/:id, configured with the Mini format (see
              pages/Mini.tsx and lib/puzzleFormat.ts), so there is one game
              system and two sizes rather than two implementations. */}
          <Route path="/mini" element={<MiniDaily />} />
          <Route path="/mini/archive" element={<MiniArchive />} />
          <Route path="/mini/archive/:puzzleId" element={<MiniArchivePuzzle />} />
          {Mega && (
            <>
              <Route path="/mega" element={<Suspense fallback={null}><Mega /></Suspense>} />
              {MegaArchive && <Route path="/mega/archive" element={<Suspense fallback={null}><MegaArchive /></Suspense>} />}
              {MegaArchive && <Route path="/mega/archive/:archiveSlug" element={<Suspense fallback={null}><Mega /></Suspense>} /> }
              {MegaJoinRoom && <Route path="/mega/room" element={<Suspense fallback={null}><MegaJoinRoom /></Suspense>} />}
              <Route path="/mega/room/:roomId" element={<Suspense fallback={null}><Mega /></Suspense>} />
            </>
          )}
          {/* Unlisted playtesting area — never linked from normal nav, kept
              out of search indexes via SEO's noIndex (see BetaLibrary/
              BetaPuzzle). No login, no admin gate: unlisted, not secret. */}
          <Route path="/beta" element={<BetaLibrary />} />
          <Route path="/beta/:puzzleId" element={<BetaPuzzle />} />
          {/* Public custom-puzzle creator (Phase 2). Anyone may create,
              signed in or not; /custom/:shareId is the playable link. */}
          <Route path="/create" element={<CreatePuzzle />} />
          {/* /p/:shortCode is the link new shares use; /custom/:shareId is the
              permanent original. Both render the same page and puzzle identity. */}
          <Route path="/p/:shortCode" element={<CustomPuzzle />} />
          <Route path="/custom/:shareId" element={<CustomPuzzle />} />
          <Route path="/creator/:publicSlug" element={<CreatorProfilePage />} />
          <Route path="/favorites" element={<Favorites />} />
          <Route path="/my-puzzles" element={<Suspense fallback={null}><MyPuzzles /></Suspense>} />
          {Community && (
            <Route path="/community" element={<Suspense fallback={null}><Community /></Suspense>} />
          )}
          {Friends && (
            <Route path="/friends" element={<Suspense fallback={null}><Friends /></Suspense>} />
          )}
          {Join && (
            <Route path="/join/:code" element={<Suspense fallback={null}><Join /></Suspense>} />
          )}
          {CommunityFixtures && (
            <Route path="/__fixtures/community" element={<Suspense fallback={null}><CommunityFixtures /></Suspense>} />
          )}
          {MiniFixtures && (
            <Route path="/__fixtures/mini" element={<Suspense fallback={null}><MiniFixtures /></Suspense>} />
          )}
          {LuckyBotFixtures && (
            <Route path="/__fixtures/lucky-bot" element={<Suspense fallback={null}><LuckyBotFixtures /></Suspense>} />
          )}
          {/* The only page that completes a sign-in: the shared sign-in page
              sends the browser back here with a one-time code (see
              lib/platformSignIn.ts). It renders inside OnboardingGate like
              everything else, so the gate re-checks once the session exists. */}
          <Route path="/auth/callback" element={<AuthCallback />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/how-to-play" element={<HowToPlay />} />
          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
  </Route>
));

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <RouterProvider router={router} />
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
