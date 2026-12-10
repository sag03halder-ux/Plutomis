/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  safelist: [
    // Dynamic grade-bar / grade-text classes (constructed via string concat in
    // lead-intelligence.tsx → gradeDisplayMap). Without safelist, Tailwind
    // purges them in production and bars render unstyled.
    "bg-emerald-500", "text-emerald-500",
    "bg-blue-500",    "text-blue-500",
    "bg-amber-500",   "text-amber-500",
    "bg-slate-500",   "text-slate-500",
    "bg-red-500",     "text-red-500",
    "bg-red-400",     "text-red-400",
    // Risk badges
    "bg-red-500/10",  "text-red-500",
    "bg-amber-500/10","text-amber-500",
    "bg-blue-500/10", "text-blue-500",
    // Status dots
    "bg-emerald-500", "bg-amber-500", "bg-blue-500", "bg-red-500",
    // Campaign status pills (Dashboard)
    "bg-emerald-500/10", "text-emerald-500",
    "bg-amber-500/10",   "text-amber-500",
    "bg-blue-500/10",    "text-blue-500",
  ],
  theme: {
  	container: {
  		center: true,
  		padding: '2rem',
  		screens: {
  			'2xl': '1400px'
  		}
  	},
  	extend: {
  		colors: {
  			border: 'hsl(var(--border))',
  			input: 'hsl(var(--input))',
  			ring: 'hsl(var(--ring))',
  			background: 'hsl(var(--background))',
  			foreground: 'hsl(var(--foreground))',
  			primary: {
  				DEFAULT: 'hsl(var(--primary))',
  				foreground: 'hsl(var(--primary-foreground))'
  			},
  			secondary: {
  				DEFAULT: 'hsl(var(--secondary))',
  				foreground: 'hsl(var(--secondary-foreground))'
  			},
  			destructive: {
  				DEFAULT: 'hsl(var(--destructive))',
  				foreground: 'hsl(var(--destructive-foreground))'
  			},
  			muted: {
  				DEFAULT: 'hsl(var(--muted))',
  				foreground: 'hsl(var(--muted-foreground))'
  			},
  			accent: {
  				DEFAULT: 'hsl(var(--accent))',
  				foreground: 'hsl(var(--accent-foreground))'
  			},
  			popover: {
  				DEFAULT: 'hsl(var(--popover))',
  				foreground: 'hsl(var(--popover-foreground))'
  			},
  			card: {
  				DEFAULT: 'hsl(var(--card))',
  				foreground: 'hsl(var(--card-foreground))'
  			},
  			// Semantic status colours (see index.css). Use text-success-fg, bg-success-bg, bg-success; never raw palette colours for status.
  			success: { DEFAULT: 'hsl(var(--success))', bg: 'hsl(var(--success-bg))', fg: 'hsl(var(--success-fg))' },
  			warning: { DEFAULT: 'hsl(var(--warning))', bg: 'hsl(var(--warning-bg))', fg: 'hsl(var(--warning-fg))' },
  			danger: { DEFAULT: 'hsl(var(--danger))', bg: 'hsl(var(--danger-bg))', fg: 'hsl(var(--danger-fg))' },
  			info: { DEFAULT: 'hsl(var(--info))', bg: 'hsl(var(--info-bg))', fg: 'hsl(var(--info-fg))' },
  			neutral: { DEFAULT: 'hsl(var(--neutral))', bg: 'hsl(var(--neutral-bg))', fg: 'hsl(var(--neutral-fg))' },
  			sidebar: {
  				DEFAULT: 'hsl(var(--sidebar-background))',
  				foreground: 'hsl(var(--sidebar-foreground))',
  				primary: 'hsl(var(--sidebar-primary))',
  				'primary-foreground': 'hsl(var(--sidebar-primary-foreground))',
  				accent: 'hsl(var(--sidebar-accent))',
  				'accent-foreground': 'hsl(var(--sidebar-accent-foreground))',
  				border: 'hsl(var(--sidebar-border))',
  				ring: 'hsl(var(--sidebar-ring))'
  			}
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		},
  		keyframes: {
  			'accordion-down': {
  				from: {
  					height: '0'
  				},
  				to: {
  					height: 'var(--radix-accordion-content-height)'
  				}
  			},
  			'accordion-up': {
  				from: {
  					height: 'var(--radix-accordion-content-height)'
  				},
  				to: {
  					height: '0'
  				}
  			}
  		},
  		animation: {
  			'accordion-down': 'accordion-down 0.2s ease-out',
  			'accordion-up': 'accordion-up 0.2s ease-out'
  		}
  	}
  },
  plugins: [require("tailwindcss-animate")],
}
