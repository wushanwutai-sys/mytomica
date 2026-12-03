#!/usr/bin/env ruby
# encoding: utf-8
#
# TOMICA 收藏庫 · CSV 批次匯入 Supabase 腳本（零外部依賴，Mac 內置 Ruby 直接執行）
#
# 使用方法：
#   1. 先喺 Supabase Dashboard -> SQL Editor 執行 supabase/schema.sql
#   2. 喺專案根目錄 .env 填入 SUPABASE_URL 同 SUPABASE_ANON_KEY
#   3. 執行：ruby scripts/import_to_supabase.rb
#   （可加 --dry-run 測試解析 267 筆資料而唔實際寫入）

require 'csv'
require 'json'
require 'net/http'
require 'uri'

ROOT_DIR = File.expand_path('..', __dir__)
ENV_PATH = File.join(ROOT_DIR, '.env')
DRY_RUN  = ARGV.include?('--dry-run')

def load_dotenv(path)
  env = {}
  return env unless File.file?(path)
  File.readlines(path, encoding: 'UTF-8').each do |line|
    line = line.strip
    next if line.empty? || line.start_with?('#')
    k, v = line.split('=', 2)
    next unless k && v
    v = v.strip.gsub(/\A['"]|['"]\z/, '')
    env[k.strip] = v
  end
  env
end

def classify_group(series, num, name)
  s = series.to_s.strip
  n = num.to_s.strip
  nm = name.to_s

  return '香港限定系列' if s =~ /Hong Kong|KMB/i || nm =~ /HONG KONG|香港小巴|香港的士|九巴/i
  return '麥當勞開心樂園餐聯乘' if s.include?('麥當勞')
  return '初回特別仕様' if s == '初回特別仕様' || nm.include?('初回特別仕様')
  return 'Tomica Premium' if s =~ /Tomica Premium/i
  return 'Disney / Pixar Motors' if s =~ /Disney|Pixar|Cars Tomica/i
  return 'Dream Tomica 聯乘系列' if s =~ /Dream Tomica|Marvel|Ghibli|Kimetsu|Ultraman|Tunes|Pro Baseball/i
  return '套裝 / 場景 / 其他' if s =~ /Gift Set|Advent Calendar|Playset|Townplayset|Shop Set|Carry|Corobee/i
  if s.empty? || s == '標準版' || s == 'Standard'
    if n =~ /^No\.?\s*(\d+)$/i
      no = $1.to_i
      return '長盒版 (Long Type)' if no >= 121 && no <= 150
      return '標準版 (紅白盒)'
    end
    return '標準版 (紅白盒)'
  end
  return '長盒版 (Long Type)' if s =~ /Long Type/i
  '限定 / 特注 / 紀念版'
end

def normalize_series(series, num)
  s = series.to_s.strip
  n = num.to_s.strip
  if s.empty?
    if n =~ /^No\.?\s*(\d+)$/i
      no = $1.to_i
      return no >= 121 && no <= 150 ? 'Tomica Long Type' : '標準版'
    end
    return '標準版'
  end
  return '標準版' if s == 'Standard'
  return 'トイザらスオリジナル' if s == 'トミカザらスオリジナル'
  s
end

def parse_csv_records(csv_path)
  rows = CSV.read(csv_path, encoding: 'bom|utf-8')
  rows.shift # remove header

  shifted_count = 0
  records = rows.map do |r|
    id_str = r[0].to_s.strip
    next if id_str.empty?

    photo = r[1].to_s.strip
    name = r[2].to_s.strip
    num = r[3].to_s.strip
    raw_series = r[4].to_s.strip
    year_str = r[5].to_s.strip
    extra = r[6].to_s.strip

    # 修復 CSV 內 19 行多咗逗號導致系列／年份向右移位嘅情況
    if year_str !~ /^\d{4}$/ && extra =~ /^\d{4}$/
      raw_series = year_str if raw_series.empty?
      year_str = extra
      shifted_count += 1
    end

    series = normalize_series(raw_series, num)
    group = classify_group(series, num, name)
    year = year_str =~ /^\d{4}$/ ? year_str.to_i : nil

    {
      id: id_str.to_i,
      photo: photo.empty? ? nil : photo,
      name: name,
      number: num,
      series: series,
      raw_series: raw_series,
      series_group: group,
      year: year,
      notes: ''
    }
  end.compact

  [records, shifted_count]
end

def supabase_request(method, url, api_key, body: nil, extra_headers: {})
  uri = URI.parse(url)
  http = Net::HTTP.new(uri.host, uri.port)
  http.use_ssl = (uri.scheme == 'https')
  http.read_timeout = 30
  http.open_timeout = 15

  req_class = case method
              when :post then Net::HTTP::Post
              when :get  then Net::HTTP::Get
              else raise "Unsupported method: #{method}"
              end

  req = req_class.new(uri.request_uri)
  req['apikey'] = api_key
  req['Authorization'] = "Bearer #{api_key}"
  req['Content-Type'] = 'application/json'
  extra_headers.each { |k, v| req[k] = v }
  req.body = body if body

  http.request(req)
end

# 1. 尋找 CSV 檔案
csv_files = Dir.glob(File.join(ROOT_DIR, '*.csv'))
if csv_files.empty?
  abort '❌ 喺專案資料夾搵唔到任何 CSV 檔案！'
end
csv_path = csv_files.first
puts "📄 讀取 CSV：#{File.basename(csv_path).dup.force_encoding('UTF-8')}"

records, shifted_count = parse_csv_records(csv_path)
puts "✅ 已解析 #{records.length} 筆 TOMICA 紀錄（自動修復 #{shifted_count} 行移位欄位）"

if DRY_RUN
  puts '🧪 --dry-run 模式：以下為首 3 筆將匯入 Supabase 嘅資料樣本：'
  puts JSON.pretty_generate(records.first(3))
  exit 0
end

# 2. 讀取 .env 憑證
dotenv = load_dotenv(ENV_PATH)
supabase_url = (ENV['SUPABASE_URL'] || dotenv['SUPABASE_URL']).to_s.strip.sub(%r{/+\z}, '')
api_key      = (ENV['SUPABASE_SERVICE_ROLE_KEY'] || dotenv['SUPABASE_SERVICE_ROLE_KEY'] || ENV['SUPABASE_ANON_KEY'] || dotenv['SUPABASE_ANON_KEY']).to_s.strip

if supabase_url.empty? || api_key.empty?
  abort <<~MSG
    ❌ 尚未設定 Supabase 憑證！
    請先打開 #{ENV_PATH} 並填入：
      SUPABASE_URL=https://你的專案ID.supabase.co
      SUPABASE_ANON_KEY=你的anon_key
    然後再執行：ruby scripts/import_to_supabase.rb
  MSG
end

# 3. 分批 Upsert 寫入 Supabase（可重複執行，唔會造成重複資料）
endpoint = "#{supabase_url}/rest/v1/tomica_cars?on_conflict=id"
batch_size = 100
total_uploaded = 0

records.each_slice(batch_size).with_index(1) do |batch, idx|
  res = supabase_request(
    :post,
    endpoint,
    api_key,
    body: JSON.generate(batch),
    extra_headers: { 'Prefer' => 'resolution=merge-duplicates,return=minimal' }
  )

  unless res.is_a?(Net::HTTPSuccess)
    abort "❌ 第 #{idx} 批匯入失敗 (HTTP #{res.code})：\n#{res.body}\n\n提示：請確認已喺 Supabase SQL Editor 執行 supabase/schema.sql。"
  end

  total_uploaded += batch.length
  puts "⬆️  第 #{idx} 批完成：已匯入 #{total_uploaded} / #{records.length} 筆"
end

# 4. 同步 PostgreSQL ID Sequence，確保之後新增車仔會由 MAX(id) + 1 開始
seq_res = supabase_request(:post, "#{supabase_url}/rest/v1/rpc/sync_tomica_id_seq", api_key, body: '{}')
if seq_res.is_a?(Net::HTTPSuccess)
  puts '🔢 已同步資料表 ID 序號（日後新增車仔將自動從 268 開始）'
else
  puts "⚠️  同步 ID 序號回應 HTTP #{seq_res.code}（可忽略或於 SQL Editor 執行 SELECT sync_tomica_id_seq();）"
end

# 5. 驗證最終筆數
count_res = supabase_request(
  :get,
  "#{supabase_url}/rest/v1/tomica_cars?select=id&limit=1",
  api_key,
  extra_headers: { 'Prefer' => 'count=exact' }
)
if count_res.is_a?(Net::HTTPSuccess) && count_res['content-range']
  total_in_db = count_res['content-range'].split('/').last
  puts "🎉 全部匯入完成！Supabase `tomica_cars` 目前共有 #{total_in_db} 筆紀錄。"
else
  puts "🎉 全部 #{total_uploaded} 筆資料已成功寫入 Supabase！"
end
