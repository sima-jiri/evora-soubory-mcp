# Stav

3. 12. 2026: Verze 1 jen pro čtení je napsaná a otestovaná proti mockované službě (51 testů). Konektor vidí 10 složek sdílení Evora CZ (seznam od Jirky), umí výpis, přehled projektu s počty souborů a prázdnými složkami, hledání podle názvu, čtení PDF/DOCX/XLSX/textu a odkaz ke stažení. Služba pro EVORASERVER (`server/soubory`) je napsaná podle osvědčené služby příloh Pohody, ale ještě neběžela na serveru.

Ještě není nasazeno: instalace služby, hostname `soubory.evora-api.app` v tunelu, registrace v Entra, projekt na Vercelu. Postup je v docs/NASTAVENI.md.

Další krok po zprovoznění čtení: s Jirkou projít strukturu 100-Obchod a optimalizovat šablonu projektu (dnes obchodníci dávají vše do jedné složky a prázdné podsložky se musí proklikávat). Pak verze 2: zakládání projektu ze šablony, nové složky a nahrávání podkladů (i velkých, přímo na server) přes náhled a potvrzení, převzetí příloh z e-mailu a OneDrivu.
