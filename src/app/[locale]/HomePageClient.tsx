'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { ArrowRight, Lock, Sparkles, Shield, Zap, Wrench } from 'lucide-react';
import { Header } from '@/components/layout/Header';
import { Footer } from '@/components/layout/Footer';
import { ToolGrid } from '@/components/tools/ToolGrid';
import { Button } from '@/components/ui/Button';
import { getAllTools, getPopularTools } from '@/config/tools';
import { type Locale } from '@/lib/i18n/config';

interface HomePageClientProps {
  locale: Locale;
  localizedToolContent?: Record<string, { title: string; description: string }>;
}

export default function HomePageClient({ locale, localizedToolContent }: HomePageClientProps) {
  const t = useTranslations();
  const allTools = getAllTools();
  const popularTools = getPopularTools();

  return (
    <div className="min-h-screen flex flex-col bg-[hsl(var(--color-background))]">
      <Header locale={locale} />

      <main id="main-content" className="flex-1" tabIndex={-1}>

        {/* Compact Hero Strip */}
        <section
          className="relative py-6 border-b border-[hsl(var(--color-border))] bg-[hsl(var(--color-muted)/0.3)]"
          aria-labelledby="hero-title"
        >
          <div className="container mx-auto px-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              {/* Brand + tagline */}
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-[hsl(var(--color-primary)/0.1)] border border-[hsl(var(--color-primary)/0.2)]">
                  <Sparkles className="h-3.5 w-3.5 text-[hsl(var(--color-primary))]" aria-hidden="true" />
                  <span className="text-xs font-semibold text-[hsl(var(--color-primary))]">
                    {t('common.brand')}
                  </span>
                </div>
                <h1 id="hero-title" className="text-sm text-[hsl(var(--color-muted-foreground))] hidden sm:block">
                  {t('home.hero.subtitle')}
                </h1>
              </div>

              {/* Inline badges + CTA */}
              <div className="flex items-center flex-wrap gap-3">
                <span className="flex items-center gap-1.5 text-xs text-[hsl(var(--color-muted-foreground))]">
                  <Shield className="h-3.5 w-3.5 text-green-500" />
                  {t('common.footer.privacyBadge')}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-[hsl(var(--color-muted-foreground))]">
                  <Zap className="h-3.5 w-3.5 text-yellow-500" />
                  100% Free
                </span>
                <Link href={`/${locale}/tools`}>
                  <Button variant="primary" size="sm" className="h-8 px-4 text-sm">
                    {t('home.hero.cta')}
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* Popular Tools — immediately visible, no scroll needed */}
        <section className="py-8" aria-labelledby="popular-tools-heading">
          <div className="container mx-auto px-4">
            <div className="flex items-center justify-between mb-6">
              <h2 id="popular-tools-heading" className="text-xl font-bold text-[hsl(var(--color-foreground))]">
                {t('home.popularTools.title')}
              </h2>
              <Link
                href={`/${locale}/tools`}
                className="text-sm text-[hsl(var(--color-primary))] hover:underline flex items-center gap-1"
              >
                {t('home.hero.cta')}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <ToolGrid
              tools={popularTools}
              locale={locale}
              localizedToolContent={localizedToolContent}
            />
          </div>
        </section>

        {/* Mini stats bar */}
        <section className="py-6 border-t border-[hsl(var(--color-border))] bg-[hsl(var(--color-muted)/0.3)]" aria-label="Statistics">
          <div className="container mx-auto px-4">
            <div className="flex flex-wrap justify-center gap-8 text-center">
              <div>
                <span className="text-2xl font-bold text-[hsl(var(--color-primary))]">{allTools.length}+</span>
                <p className="text-xs text-[hsl(var(--color-muted-foreground))] mt-0.5 uppercase tracking-wider">{t('home.stats.pdfTools')}</p>
              </div>
              <div>
                <span className="text-2xl font-bold text-[hsl(var(--color-primary))]">100%</span>
                <p className="text-xs text-[hsl(var(--color-muted-foreground))] mt-0.5 uppercase tracking-wider">{t('home.stats.freeToUse')}</p>
              </div>
              <div>
                <span className="text-2xl font-bold text-[hsl(var(--color-primary))]">0</span>
                <p className="text-xs text-[hsl(var(--color-muted-foreground))] mt-0.5 uppercase tracking-wider">{t('home.stats.filesUploaded')}</p>
              </div>
            </div>
          </div>
        </section>

      </main>

      <Footer locale={locale} />
    </div>
  );
}
