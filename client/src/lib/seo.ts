export const SITE_URL = 'https://bewithme.live';
export const SEO_IMAGE = 'https://bewithme.live/seo-og.png';
export const SEO_IMAGE_ALT = 'Be With Me Live: live streaming for creators and their fans';
export const SIGNUP_URL = '/auth/signup?next=creator';

export const SITEMAP_PATHS: string[] = [
  "/",
  "/live-streaming-app-that-pays-creators",
  "/get-paid-to-go-live-with-few-followers",
  "/founding",
  "/android",
  "/support",
  "/terms",
  "/privacy",
  "/safety",
  "/giveaway-rules"
];

export type Block =
  | { t: 'cta' }
  | { t: 'h2' | 'h3' | 'p' | 'quote'; x: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'table'; head: string[]; rows: string[][] };

export interface SeoPage {
  path: string;
  title: string;
  description: string;
  h1: string;
  short: string;
  opening: string;
  blocks: Block[];
  faq: { q: string; a: string }[];
  sources?: string[][];
  related: string[][];
}

export const SEO_PAGES: Record<string, SeoPage> = {
  "/live-streaming-app-that-pays-creators": {
    "path": "/live-streaming-app-that-pays-creators",
    "title": "Live Streaming App That Pays Creators | Be With Me",
    "description": "See how Be With Me pays creators for live gifts and memberships, when you can withdraw, and how to start streaming for free on iPhone or the web.",
    "h1": "A live streaming app that pays creators through their fans",
    "short": "Live streaming app that pays creators",
    "opening": "Be With Me is a live streaming app where your viewers can pay you through virtual gifts and monthly memberships. You don't get paid for time spent online or for views, and you only earn when someone chooses to support you.",
    "blocks": [
      {
        "t": "cta"
      },
      {
        "t": "h2",
        "x": "How creators earn on Be With Me"
      },
      {
        "t": "h3",
        "x": "Virtual gifts during your lives"
      },
      {
        "t": "p",
        "x": "Viewers buy threads and use them to send you gifts while you stream. Creators receive **$4.76 per 1,000-coin gift**. Be With Me calls its coins **threads**, so in the app this is a gift of 1,000 threads. No additional platform percentage is taken off when you receive a gift."
      },
      {
        "t": "p",
        "x": "Gifts are one-time payments. A viewer might send one to say thanks for an answer, to congratulate you on finishing a workout, or simply because they enjoyed the show."
      },
      {
        "t": "h3",
        "x": "Monthly memberships"
      },
      {
        "t": "p",
        "x": "You can also offer monthly memberships for viewers who want to support you regularly. Watching and following are free, and memberships are optional for both you and your viewers. During creator setup you choose whether to turn memberships on and what to charge."
      },
      {
        "t": "p",
        "x": "Under the [founding creator offer](/founding) for the first 25 creators, **creators keep 80%, locked for 12 months**. That 80% applies to **net membership receipts**, meaning what is left after card or app store fees. The 12 months start on the day the founding creator begins."
      },
      {
        "t": "p",
        "x": "The founding offer has a separate application. Founding creators are asked to schedule one show a week for four weeks and to share one story or bio link with their own audience. Creating a regular creator account doesn't submit that application. For questions about your rate, including what applies after 12 months or if you aren't a founding creator, contact [Be With Me support](/support)."
      },
      {
        "t": "h2",
        "x": "Illustrative earnings examples"
      },
      {
        "t": "p",
        "x": "**These examples are illustrative only.** They show the arithmetic for specific gifts and memberships. They are not a forecast or a guarantee, and a show can also earn nothing."
      },
      {
        "t": "table",
        "head": [
          "Illustrative case",
          "Calculation",
          "Creator amount"
        ],
        "rows": [
          [
            "1 gift of 1,000 threads",
            "1 × $4.76",
            "$4.76"
          ],
          [
            "3 gifts of 1,000 threads",
            "3 × $4.76",
            "$14.28"
          ],
          [
            "10 gifts of 1,000 threads",
            "10 × $4.76",
            "$47.60"
          ],
          [
            "1 membership priced at $19.99, bought on the web",
            "80% of $19.11 left after the card fee",
            "$15.29"
          ],
          [
            "1 membership priced at $19.99, bought in the iPhone app",
            "80% of what Be With Me receives from Apple",
            "Varies with Apple's fee"
          ]
        ]
      },
      {
        "t": "p",
        "x": "The web example uses the standard card fee of 2.9% plus 30 cents. Apple keeps a share of purchases made in the iPhone app before the creator's share is calculated, so the creator receives less from the same listed price. All figures are in US dollars, before your taxes, and before any refunds or disputes."
      },
      {
        "t": "h2",
        "x": "When and how you get paid"
      },
      {
        "t": "ol",
        "items": [
          "Each gift stays pending for **14 days** after the viewer sends it.",
          "Once you have at least **$10 available**, open your Earnings page and request a payout.",
          "Choose Wise, Payoneer or bank transfer and enter the details for that account.",
          "A person at Be With Me sends the payout. Payouts are not instant, and there is no promised delivery date."
        ]
      },
      {
        "t": "p",
        "x": "As the [Terms of Service](/terms) explain, Be With Me may ask for identity or tax information before releasing funds, and may review a payout if the payment behind a gift was refunded or disputed. You are responsible for taxes on what you earn. No payout account is needed to sign up."
      },
      {
        "t": "h2",
        "x": "Who can go live, and on which devices"
      },
      {
        "t": "ul",
        "items": [
          "**Age:** Be With Me is for people 18 and over. Sign-up asks for your birthday. The [BeWithMe Live app](https://apps.apple.com/us/app/bewithme-live/id6762570546) is rated 17+ on the Apple App Store, but the account rule on both the app and the website is 18+.",
          "**Followers:** You don't need any followers to become a creator. Becoming a creator is free.",
          "**iPhone and iPad:** BeWithMe Live is a free download from the US App Store and requires iOS or iPadOS 15.0 or later.",
          "**Web browser:** You can sign up and go live at [bewithme.live](/) without installing anything. Allow camera and microphone access when your browser asks.",
          "**Android:** Use the website in your browser, or see the [Android download options](/android)."
        ]
      },
      {
        "t": "h2",
        "x": "How to start"
      },
      {
        "t": "ol",
        "items": [
          "Create a free account with your name, a username, your email, a password and your birthday.",
          "Set up your creator page with a photo, a short description and the kind of show you make.",
          "Choose whether to offer memberships, then tap Finish.",
          "Go live now or schedule your first show.",
          "Share your live link with people who already know you, for example in an Instagram or TikTok story."
        ]
      },
      {
        "t": "p",
        "x": "If you want a plan for that first show, read [how to get paid to go live with few followers](/get-paid-to-go-live-with-few-followers)."
      },
      {
        "t": "h2",
        "x": "Is Be With Me a good fit for you?"
      },
      {
        "t": "p",
        "x": "Be With Me is new, and it doesn't have a large built-in audience that will find you automatically. It works best if you already have even a small group of people who watch or talk with you and you're willing to invite them over."
      },
      {
        "t": "p",
        "x": "You don't have to leave your current platforms. Be With Me doesn't require exclusivity, so you can keep posting on TikTok, Instagram, YouTube or Twitch and use Be With Me for shows with your regular viewers. It's a weaker fit if you want a platform mainly to bring you brand-new viewers, or if you expect to be paid for every minute you stream."
      },
      {
        "t": "p",
        "x": "You may also come across AI-generated hosts on Be With Me, such as Maren Solis. Those hosts are AI and are labeled as AI hosts. They are not real creators or customer testimonials."
      },
      {
        "t": "h2",
        "x": "Five questions to ask any live streaming app"
      },
      {
        "t": "ol",
        "items": [
          "What exactly earns money: views, hours, gifts, memberships or ads?",
          "Is the creator's share calculated before or after payment and app store fees?",
          "How long are earnings held, and what is the minimum withdrawal?",
          "Do you need a certain number of followers before you can go live or get paid?",
          "Are you allowed to keep streaming on other platforms?"
        ]
      }
    ],
    "faq": [
      {
        "q": "Does Be With Me pay you just for going live?",
        "a": "No. Creators earn when viewers send gifts or buy memberships. There is no hourly pay or payment per view."
      },
      {
        "q": "How much is a 1,000-coin gift worth to a creator?",
        "a": "It's $4.76 per 1,000-coin gift. The coins are called threads in the app, and no further percentage is taken off when the creator receives a gift."
      },
      {
        "q": "Is the 80% taken from the full membership price?",
        "a": "No. The founding offer's 80% is calculated on net membership receipts, after card or app store fees. The founding offer describes this rate as locked for 12 months for the first 25 creators."
      },
      {
        "q": "Can I cash out instantly?",
        "a": "No. Gifts are pending for 14 days. You can request a payout once $10 is available, and Be With Me sends it by Wise, Payoneer or bank transfer."
      },
      {
        "q": "Do I need an iPhone to use Be With Me?",
        "a": "No. The BeWithMe Live app is available on the Apple App Store, and you can also use bewithme.live in a web browser."
      },
      {
        "q": "Can my live streams be recorded?",
        "a": "Yes. Live streams and Suite video calls may be recorded and stored as replays. Check your background before going live, and get permission from anyone else who appears on camera."
      }
    ],
    "related": [
      [
        "/get-paid-to-go-live-with-few-followers",
        "How to get paid to go live with few followers"
      ],
      [
        "/founding",
        "Founding creator offer"
      ],
      [
        "/terms",
        "Terms of Service and creator payout terms"
      ],
      [
        "/",
        "Watch live shows on Be With Me"
      ]
    ]
  },
  "/get-paid-to-go-live-with-few-followers": {
    "path": "/get-paid-to-go-live-with-few-followers",
    "title": "How to Get Paid to Go Live With Few Followers",
    "description": "A practical guide to going live and earning with a small following: platform requirements, a 30-minute first show plan, and how to invite your first viewers.",
    "h1": "How to get paid to go live with few followers",
    "short": "Get paid to go live with few followers",
    "opening": "You can earn money from live streams with a small following if a few of your viewers choose to send gifts or pay for a membership. Start by picking a platform where you're allowed to go live, run the same kind of show for a few weeks, and invite people who already know what you do.",
    "blocks": [
      {
        "t": "h2",
        "x": "Check where you can go live"
      },
      {
        "t": "p",
        "x": "Going live and getting paid are often two different steps. A platform may let you start a stream while requiring more followers or a separate approval before you can earn. The table below covers the requirements each platform publishes. We checked these pages on December 30, 2026; rules can change and can differ by country."
      },
      {
        "t": "table",
        "head": [
          "Platform",
          "Going live",
          "Getting paid"
        ],
        "rows": [
          [
            "Be With Me",
            "18 or older. Create a free account and set up a creator page. No follower minimum.",
            "Gift and membership earnings when viewers pay. Gifts are pending for 14 days; the minimum payout is $10."
          ],
          [
            "TikTok",
            "18 or older, plus follower thresholds that may vary by region. TikTok's help page doesn't give one number for every country.",
            "18 or older to send or receive gifts during LIVE (19 in South Korea). LIVE and gifts aren't available everywhere."
          ],
          [
            "YouTube",
            "At least 16, with a verified channel and no live streaming restrictions in the past 90 days. Going live from a phone requires at least 50 subscribers and may take up to 24 hours to enable the first time.",
            "Channel memberships require acceptance into the YouTube Partner Program and at least 500 subscribers, plus activity and watch-time or Shorts-view requirements. YouTube says its partner program changes start February 1, 2027."
          ],
          [
            "Twitch",
            "Check Twitch's current rules and your Creator Dashboard before starting.",
            "Twitch announced on May 13, 2026 that eligible streamers worldwide would get access to subscriptions and Bits without needing Affiliate status. It also said payouts still require Affiliate or Partner status."
          ]
        ]
      },
      {
        "t": "p",
        "x": "If you're on TikTok and don't see the LIVE option, check your eligibility in the app and on [TikTok's LIVE help page](https://support.tiktok.com/en/live-gifts-wallet/tiktok-live/what-is-tiktok-live). The official sources for the other rows are listed at the end of this guide."
      },
      {
        "t": "h2",
        "x": "1. Pick a show you can repeat"
      },
      {
        "t": "p",
        "x": "Choose something specific enough that a person can tell in one sentence why they'd join. Start with what you already know how to do."
      },
      {
        "t": "ul",
        "items": [
          "**Fitness:** a 30-minute workout that doesn't need equipment.",
          "**Beauty or fashion:** fixing three common makeup or outfit problems that viewers send in.",
          "**Cooking:** making one weeknight meal and answering questions as you go.",
          "**Art or music:** working on one piece and taking requests near the end.",
          "**Talk shows:** a weekly conversation about one topic your viewers care about."
        ]
      },
      {
        "t": "p",
        "x": "Give it a name and a regular time, such as \"Sunday 20-minute stretch, 10 a.m. ET.\" A regular schedule makes it easier for the same few people to come back."
      },
      {
        "t": "h2",
        "x": "2. Invite the people you already have"
      },
      {
        "t": "p",
        "x": "Your first viewers are more likely to come from people who recognize you than from strangers browsing a new platform. Post the date, the time with your time zone, and one sentence about what you'll do. Share it again shortly before you start."
      },
      {
        "t": "p",
        "x": "You can copy this invitation:"
      },
      {
        "t": "quote",
        "x": "I'm going live this Sunday at 10 a.m. ET for a 20-minute stretch, no equipment needed. Bring your questions about tight hips or backs. Here's the link: [your link]"
      },
      {
        "t": "p",
        "x": "Send personal messages only to people who would reasonably want them. Asking a few regular commenters to join is usually more useful than messaging a long list of strangers. If nobody follows you anywhere yet, start by sharing short clips of your show on the platform where you already spend time."
      },
      {
        "t": "h2",
        "x": "3. Run a simple 30-minute first show"
      },
      {
        "t": "table",
        "head": [
          "Time",
          "What to do"
        ],
        "rows": [
          [
            "Before you start",
            "Charge your phone, check your connection, face a light source and record a short test to check your sound. Remove anything in the background that shows your address or other private details."
          ],
          [
            "0–5 minutes",
            "Say what today's show is about and start doing it, even if only one person is there."
          ],
          [
            "5–20 minutes",
            "Do the main activity. Ask easy questions, like where people are watching from or what they'd like to see next. Greet people by name when they comment."
          ],
          [
            "20–25 minutes",
            "Answer questions. Repeat the topic once for anyone who arrived late."
          ],
          [
            "25–30 minutes",
            "If it fits, explain once how viewers can support you. Thank everyone and announce the next show."
          ]
        ]
      },
      {
        "t": "p",
        "x": "If the chat is quiet, keep going with your plan. Silence usually means people are watching without typing, or haven't arrived yet. Don't buy followers or viewers; they won't become paying supporters."
      },
      {
        "t": "h2",
        "x": "4. Offer one easy way to support you"
      },
      {
        "t": "p",
        "x": "Start with optional gifts. They're a small commitment for the viewer and don't require you to promise anything every month. Thank people who send gifts, and treat people who only watch with the same friendliness."
      },
      {
        "t": "p",
        "x": "A simple way to mention it:"
      },
      {
        "t": "quote",
        "x": "Thanks for coming. These shows are free to watch. If you'd like to support them, you can send a gift, and if you'd like more time together, I also have a monthly membership."
      },
      {
        "t": "p",
        "x": "Add a membership after you've run a few shows and know what people want more of. Promise only what you can keep delivering, such as one extra members' show each month. Ask your viewers what would be worth paying for before you set the price."
      },
      {
        "t": "h2",
        "x": "5. Keep track of what brings people back"
      },
      {
        "t": "p",
        "x": "After each show, write down how many people joined, who came back from last time, which questions they asked and whether anyone paid. Change one thing for the next show. After four shows, keep the format and time that brought back the most familiar faces."
      },
      {
        "t": "h2",
        "x": "Trying this on Be With Me"
      },
      {
        "t": "p",
        "x": "You can become a Be With Me creator for free without any followers. Use the [iPhone app](https://apps.apple.com/us/app/bewithme-live/id6762570546) or a web browser. Creators receive **$4.76 per 1,000-coin gift**. Be With Me calls its coins **threads**, so in the app this is a gift of 1,000 threads. Under the [founding creator offer](/founding) for the first 25 creators, **creators keep 80%, locked for 12 months**. That 80% applies to **net membership receipts**, meaning what is left after card or app store fees. The 12 months start on the day the founding creator begins."
      },
      {
        "t": "p",
        "x": "**Illustrative example:** if three viewers each send one gift of 1,000 threads, that's 3 × $4.76 = $14.28, before taxes. This is only a calculation. Your actual earnings depend on what viewers choose to pay and could be zero."
      },
      {
        "t": "p",
        "x": "Be With Me is a new platform, so plan to bring your own first viewers. You can keep using your other platforms while you try it. See the full breakdown of [how Be With Me pays creators](/live-streaming-app-that-pays-creators)."
      },
      {
        "t": "h2",
        "x": "Stay safe on your first streams"
      },
      {
        "t": "ul",
        "items": [
          "Don't share your home address, phone number, financial details or daily routine.",
          "Use music you have the rights to use, or stream without background music.",
          "Block or report anyone who harasses you. On Be With Me, read the [content and safety policy](/safety).",
          "Never pay someone who promises that a live streaming app will pay you a fixed income."
        ]
      }
    ],
    "faq": [
      {
        "q": "Can I go live with zero followers?",
        "a": "On Be With Me, yes, as long as you're 18 or older and have set up a creator page. Other platforms set their own requirements, so check the table above and the official links below."
      },
      {
        "q": "How many followers do I need for TikTok LIVE?",
        "a": "TikTok says you must be at least 18 and meet follower thresholds that may vary by region. Its official help page doesn't list a single follower number for all countries."
      },
      {
        "q": "Will I make money on my first live stream?",
        "a": "Maybe, but don't count on it. Viewers decide whether to pay. Use the first few shows to find a format people come back to."
      },
      {
        "q": "Do I need special equipment?",
        "a": "No. A phone or a computer with a camera and microphone, a stable internet connection and decent light are enough to start. Test your audio first, because viewers can follow a plain picture more easily than they can follow sound they can't hear."
      },
      {
        "q": "Should I quit TikTok or Instagram to try another app?",
        "a": "No. Keep the places where people already find you and invite a small group to try one show elsewhere. Be With Me doesn't require exclusivity."
      }
    ],
    "sources": [
      [
        "TikTok: What is TikTok LIVE?",
        "https://support.tiktok.com/en/live-gifts-wallet/tiktok-live/what-is-tiktok-live"
      ],
      [
        "TikTok: Age requirements for TikTok LIVE",
        "https://support.tiktok.com/en/live-gifts-wallet/tiktok-live/age-requirements-for-tiktok-live"
      ],
      [
        "YouTube: Get started with live streaming",
        "https://support.google.com/youtube/answer/2474026?hl=en"
      ],
      [
        "YouTube: Create a live stream on mobile",
        "https://support.google.com/youtube/answer/9228390?hl=en"
      ],
      [
        "YouTube: How to earn money on YouTube",
        "https://support.google.com/youtube/answer/72857?hl=en"
      ],
      [
        "Twitch: Monetization for All (published May 13, 2026)",
        "https://blog.twitch.tv/en/2026/05/13/monetization-for-all/"
      ]
    ],
    "related": [
      [
        "/live-streaming-app-that-pays-creators",
        "How the Be With Me live streaming app pays creators"
      ],
      [
        "/founding",
        "Founding creator offer"
      ],
      [
        "/support",
        "Be With Me help"
      ],
      [
        "/",
        "Watch live shows on Be With Me"
      ]
    ]
  }
};

export const SEO_META: Record<string, {
  title: string;
  description: string;
  canonical: string;
  type: string;
  schema: Record<string, unknown>;
}> = {
  "/": {
    "title": "Be With Me Live: Watch Live Shows or Go Live",
    "description": "Watch creators live, chat and send gifts on Be With Me. Go live for free on iPhone or the web and earn from gifts and memberships. For people 18 and over.",
    "canonical": "https://bewithme.live/",
    "type": "website",
    "schema": {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "Organization",
          "@id": "https://bewithme.live/#organization",
          "name": "Be With Me",
          "legalName": "1 Stop Resolutions LLC",
          "url": "https://bewithme.live/",
          "logo": {
            "@type": "ImageObject",
            "url": "https://bewithme.live/icon-512.png",
            "width": 512,
            "height": 512
          },
          "email": "support@bewithme.live"
        },
        {
          "@type": "WebSite",
          "@id": "https://bewithme.live/#website",
          "name": "Be With Me",
          "alternateName": [
            "Be With Me Live",
            "BeWithMe Live"
          ],
          "url": "https://bewithme.live/",
          "inLanguage": "en",
          "publisher": {
            "@id": "https://bewithme.live/#organization"
          }
        },
        {
          "@type": "WebPage",
          "@id": "https://bewithme.live/#webpage",
          "url": "https://bewithme.live/",
          "name": "Be With Me Live: Watch Live Shows or Go Live",
          "description": "Watch creators live, chat and send gifts on Be With Me. Go live for free on iPhone or the web and earn from gifts and memberships. For people 18 and over.",
          "inLanguage": "en",
          "isPartOf": {
            "@id": "https://bewithme.live/#website"
          },
          "about": {
            "@id": "https://bewithme.live/#app"
          },
          "primaryImageOfPage": {
            "@type": "ImageObject",
            "url": "https://bewithme.live/seo-og.png"
          }
        },
        {
          "@type": "MobileApplication",
          "@id": "https://bewithme.live/#app",
          "name": "BeWithMe Live",
          "alternateName": "Be With Me",
          "url": "https://bewithme.live/",
          "description": "Watch creators live, chat and send gifts on Be With Me. Go live for free on iPhone or the web and earn from gifts and memberships. For people 18 and over.",
          "operatingSystem": "iOS 15.0 or later, iPadOS 15.0 or later",
          "applicationCategory": "SocialNetworkingApplication",
          "installUrl": "https://apps.apple.com/us/app/bewithme-live/id6762570546",
          "sameAs": [
            "https://apps.apple.com/us/app/bewithme-live/id6762570546"
          ],
          "image": "https://bewithme.live/icon-512.png",
          "inLanguage": "en",
          "offers": {
            "@type": "Offer",
            "price": "0",
            "priceCurrency": "USD"
          },
          "publisher": {
            "@id": "https://bewithme.live/#organization"
          }
        }
      ]
    }
  },
  "/live-streaming-app-that-pays-creators": {
    "title": "Live Streaming App That Pays Creators | Be With Me",
    "description": "See how Be With Me pays creators for live gifts and memberships, when you can withdraw, and how to start streaming for free on iPhone or the web.",
    "canonical": "https://bewithme.live/live-streaming-app-that-pays-creators",
    "type": "article",
    "schema": {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebPage",
          "@id": "https://bewithme.live/live-streaming-app-that-pays-creators#webpage",
          "url": "https://bewithme.live/live-streaming-app-that-pays-creators",
          "name": "Live Streaming App That Pays Creators | Be With Me",
          "description": "See how Be With Me pays creators for live gifts and memberships, when you can withdraw, and how to start streaming for free on iPhone or the web.",
          "inLanguage": "en",
          "isPartOf": {
            "@id": "https://bewithme.live/#website"
          },
          "breadcrumb": {
            "@id": "https://bewithme.live/live-streaming-app-that-pays-creators#breadcrumb"
          },
          "primaryImageOfPage": {
            "@type": "ImageObject",
            "url": "https://bewithme.live/seo-og.png"
          }
        },
        {
          "@type": "Article",
          "@id": "https://bewithme.live/live-streaming-app-that-pays-creators#article",
          "headline": "A live streaming app that pays creators through their fans",
          "description": "See how Be With Me pays creators for live gifts and memberships, when you can withdraw, and how to start streaming for free on iPhone or the web.",
          "inLanguage": "en",
          "image": "https://bewithme.live/seo-og.png",
          "datePublished": "2026-12-30",
          "dateModified": "2026-12-30",
          "mainEntityOfPage": {
            "@id": "https://bewithme.live/live-streaming-app-that-pays-creators#webpage"
          },
          "author": {
            "@type": "Organization",
            "name": "Be With Me",
            "url": "https://bewithme.live/"
          },
          "publisher": {
            "@type": "Organization",
            "name": "Be With Me",
            "logo": {
              "@type": "ImageObject",
              "url": "https://bewithme.live/icon-512.png"
            }
          }
        },
        {
          "@type": "BreadcrumbList",
          "@id": "https://bewithme.live/live-streaming-app-that-pays-creators#breadcrumb",
          "itemListElement": [
            {
              "@type": "ListItem",
              "position": 1,
              "name": "Be With Me",
              "item": "https://bewithme.live/"
            },
            {
              "@type": "ListItem",
              "position": 2,
              "name": "Live streaming app that pays creators",
              "item": "https://bewithme.live/live-streaming-app-that-pays-creators"
            }
          ]
        }
      ]
    }
  },
  "/get-paid-to-go-live-with-few-followers": {
    "title": "How to Get Paid to Go Live With Few Followers",
    "description": "A practical guide to going live and earning with a small following: platform requirements, a 30-minute first show plan, and how to invite your first viewers.",
    "canonical": "https://bewithme.live/get-paid-to-go-live-with-few-followers",
    "type": "article",
    "schema": {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebPage",
          "@id": "https://bewithme.live/get-paid-to-go-live-with-few-followers#webpage",
          "url": "https://bewithme.live/get-paid-to-go-live-with-few-followers",
          "name": "How to Get Paid to Go Live With Few Followers",
          "description": "A practical guide to going live and earning with a small following: platform requirements, a 30-minute first show plan, and how to invite your first viewers.",
          "inLanguage": "en",
          "isPartOf": {
            "@id": "https://bewithme.live/#website"
          },
          "breadcrumb": {
            "@id": "https://bewithme.live/get-paid-to-go-live-with-few-followers#breadcrumb"
          },
          "primaryImageOfPage": {
            "@type": "ImageObject",
            "url": "https://bewithme.live/seo-og.png"
          }
        },
        {
          "@type": "Article",
          "@id": "https://bewithme.live/get-paid-to-go-live-with-few-followers#article",
          "headline": "How to get paid to go live with few followers",
          "description": "A practical guide to going live and earning with a small following: platform requirements, a 30-minute first show plan, and how to invite your first viewers.",
          "inLanguage": "en",
          "image": "https://bewithme.live/seo-og.png",
          "datePublished": "2026-12-30",
          "dateModified": "2026-12-30",
          "mainEntityOfPage": {
            "@id": "https://bewithme.live/get-paid-to-go-live-with-few-followers#webpage"
          },
          "author": {
            "@type": "Organization",
            "name": "Be With Me",
            "url": "https://bewithme.live/"
          },
          "publisher": {
            "@type": "Organization",
            "name": "Be With Me",
            "logo": {
              "@type": "ImageObject",
              "url": "https://bewithme.live/icon-512.png"
            }
          }
        },
        {
          "@type": "BreadcrumbList",
          "@id": "https://bewithme.live/get-paid-to-go-live-with-few-followers#breadcrumb",
          "itemListElement": [
            {
              "@type": "ListItem",
              "position": 1,
              "name": "Be With Me",
              "item": "https://bewithme.live/"
            },
            {
              "@type": "ListItem",
              "position": 2,
              "name": "Get paid to go live with few followers",
              "item": "https://bewithme.live/get-paid-to-go-live-with-few-followers"
            }
          ]
        }
      ]
    }
  }
};
