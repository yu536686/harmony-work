import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { PRODUCT_BRAND } from "../../branding";
import BrandWordmark from "../BrandWordmark";
import { UpdateAbout } from "../../updates/UpdateControls";
import "./About.css";

export default function About() {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string>("2.0.0");

  useEffect(() => {
    invoke<string>("plugin:app|version").then(setVersion).catch(() => {});
  }, []);

  return (
    <div className="about-page about-page-minimal">
      <div className="about-hero">
        <img src={PRODUCT_BRAND.iconPath} className="about-logo" alt="" aria-hidden="true" />
        <h1 className="about-title"><BrandWordmark /></h1>
        <span className="about-version">v{version}</span>
        <UpdateAbout />
      </div>

      <section className="about-section about-intro-section">
        <h3 className="about-section-title">软件介绍</h3>
        <p className="about-section-content about-tagline-copy">{t("about.tagline")}</p>
        <p className="about-section-content">{t("about.desc1")}</p>
        <p className="about-section-content">{t("about.desc2")}</p>
      </section>

      <section className="about-section about-license-section">
        <h3 className="about-section-title">{t("about.licenseTitle")}</h3>
        <p className="about-section-content">
          {t("about.licenseContent")}
        </p>
      </section>
    </div>
  );
}
