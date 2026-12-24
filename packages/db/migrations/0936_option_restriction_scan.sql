-- Var olan seçeneklerin TEK SEFERLİK alkol/tütün taraması (00 §9 "Kırmızı çizgi korumaları" madde 4; 08 §4.6). Bundan önce
-- seçenek adlarına hiç bakılmıyordu ("İçecek: Bira +150 TL" satılabiliyordu). Kelime listesi ve istisnalar
-- packages/core/src/menu/contracts.ts RESTRICTED_KEYWORDS ile aynıdır (test: apps/api/test/menu-restriction.test.ts).
-- Yalnız yeni kolonu (options.wa_restricted) doldurur; eski sürüm bu kolonu okumaz. Ürünlere dokunulmaz: bayraksız
-- şüpheli ürünler panelde sahibine gösterilir. Yanlış yakalanan seçeneği sahibi sebep yazarak açar.
WITH "flagged" AS (
  UPDATE "options" o
     SET "wa_restricted" = true
    FROM "option_groups" g
   WHERE g."id" = o."group_id"
     AND o."deleted_at" IS NULL
     AND o."wa_restricted" = false
     AND (lower(translate(o."name", 'çğıöşüÇĞİIÖŞÜ', 'cgiosuCGiiOSU')) ~ '(?<![a-z0-9])(bira|biralar|raki|sarap|saraplar|viski|votka|likor|tekila|alkol|alkollu|sigaralar|nargile|tutun|puro|tup|lpg|ilac|ilaclar|birasi|biralari|rakisi|rakilar|sarabi|saraplari|viskisi|viskiler|votkasi|likoru|likorler|tekilasi|sigarasi|sigaralari|tutunu|purosu|purolar|nargilesi|nargileler|sampanya|sampanyasi|konyak|konyagi|vermut|tuborg|iqos|sigara(?![^a-z0-9]+bore[gk])|(?<!(alkolsuz|meyve|karides) )kokteyl(?![^a-z0-9]+sos)|(?<!(alkolsuz|meyve|karides) )kokteyli|(?<!alkolsuz )kokteyller|puff(?![^a-z0-9]+(bore[gk]|pastry))|efes(?=[^a-z0-9]+(pilsen|malt|cl(?![a-z0-9])|bira|[0-9]))|cin(?![^a-z0-9]+(mutfa|usul|yemek|yemeg|erist|lokanta|tavug|sos|pilav|corba|salata|lahana)))(?![a-z0-9])'
       OR lower(translate(g."name", 'çğıöşüÇĞİIÖŞÜ', 'cgiosuCGiiOSU')) ~ '(?<![a-z0-9])(bira|biralar|raki|sarap|saraplar|viski|votka|likor|tekila|alkol|alkollu|sigaralar|nargile|tutun|puro|tup|lpg|ilac|ilaclar|birasi|biralari|rakisi|rakilar|sarabi|saraplari|viskisi|viskiler|votkasi|likoru|likorler|tekilasi|sigarasi|sigaralari|tutunu|purosu|purolar|nargilesi|nargileler|sampanya|sampanyasi|konyak|konyagi|vermut|tuborg|iqos|sigara(?![^a-z0-9]+bore[gk])|(?<!(alkolsuz|meyve|karides) )kokteyl(?![^a-z0-9]+sos)|(?<!(alkolsuz|meyve|karides) )kokteyli|(?<!alkolsuz )kokteyller|puff(?![^a-z0-9]+(bore[gk]|pastry))|efes(?=[^a-z0-9]+(pilsen|malt|cl(?![a-z0-9])|bira|[0-9])))(?![a-z0-9])')
  RETURNING o."id", o."tenant_id", o."name"
)
INSERT INTO "audit_log" ("tenant_id", "action", "entity_type", "entity_id", "data")
SELECT "tenant_id", 'menu.option_restriction_change', 'option', "id", jsonb_build_object('name', "name", 'from', false, 'to', true, 'reason', null, 'auto', true, 'source', 'scan')
  FROM "flagged";
