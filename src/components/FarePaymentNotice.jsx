import { useLanguage } from '../contexts/language';

const FarePaymentNotice = () => {
  const { t } = useLanguage();

  return (
    <p className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-relaxed text-slate-700">
      {t('fare_qr_notice')}{' '}
      <a
        href="https://www.gov.mo/zh-hant/news/1288763/"
        className="font-medium text-blue-700 underline underline-offset-2"
      >
        {t('fare_qr_source')}
      </a>
    </p>
  );
};

export default FarePaymentNotice;
