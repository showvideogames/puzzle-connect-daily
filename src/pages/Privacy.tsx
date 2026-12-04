import { SEO } from "@/components/SEO";
import { SiteFooter } from "@/components/SiteFooter";
import { MinimalHeader } from "@/components/MinimalHeader";

export default function Privacy() {
  return (
    <div className="min-h-screen flex flex-col items-center pt-2 pb-12">
      <SEO
        title="Sting Ray Games Privacy Notice"
        description="What information Sting Ray Games may use and why."
        path="/privacy"
      />
      <MinimalHeader />
      <main className="w-full max-w-[700px] px-4 space-y-6 text-sm leading-relaxed">
        <header>
          <h1 className="text-2xl font-bold tracking-tight">Sting Ray Games Privacy Notice</h1>
        </header>

        <p>Sting Ray Games makes daily puzzle games. This notice describes the information our games may use. What is collected depends on the game, its features, and your settings.</p>

        <p><strong>Playing and signing in.</strong> When you play, information may include the puzzle you opened, guesses or answers you submit, hints used, completion, results, and solve times. Some progress may stay in your browser. A game may also save activity on our servers under a random browser identifier or, if you sign in, an account identifier. Saved results may be used to update shared puzzle totals. Account information may include your email address, display name, profile image, and sign-in details from our providers. If you contact us, we may receive the details you choose to send.</p>

        <p><strong>Why we use it.</strong> We use this information to run the games, save progress, measure usage, improve puzzles and answer lists, troubleshoot problems, protect against abuse, and respond to support requests. Depending on what you choose to share and the feature you use, other players may see your display name, profile picture, game results, or a puzzle you publish.</p>

        <p><strong>Tools our games may use.</strong> We may use Vercel to host the games; Supabase to store game and account data; WorkOS and Google Sign-In to sign you in; PostHog and Google Analytics through the Google tag to understand visits and gameplay; Google Fonts to display type; and Cloudflare Turnstile to reduce spam. These tools may receive technical details such as browser or device information, an IP address, or the page visited, depending on how they are used. Cookies and browser storage may help remember settings, keep you signed in, or measure use.</p>

        <p><strong>Privacy questions.</strong> You can find any available privacy choices in the game or your browser settings. To ask about access, corrections, or deletion, contact <a className="underline hover:text-foreground" href="mailto:SamWestGames@gmail.com">SamWestGames@gmail.com</a>.</p>
        <p><strong>Changes.</strong> We may update this notice from time to time. Updates will be posted on this page with a new effective date.</p>

        <p><strong>Do Not Track.</strong> Our games may not respond to browser &quot;Do Not Track&quot; signals.</p>

        <p>Effective December 4, 2026.</p>
      </main>
      <SiteFooter />
    </div>
  );
}
