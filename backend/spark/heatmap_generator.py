from pyspark.sql import SparkSession
from pyspark.sql.functions import col, explode, count, approx_count_distinct, udf
from pyspark.sql.types import StringType, DoubleType
import h3

def generate_heatmap():
    # 1. Setup Spark Session
    spark = SparkSession.builder \
        .appName("HeatmapBatch") \
        .config("spark.mongodb.read.connection.uri", "mongodb://localhost:27017/running-for-earning.activities") \
        .config("spark.mongodb.write.connection.uri", "mongodb://localhost:27017/running-for-earning.heatmap_cells") \
        .getOrCreate()

    # 2. Read Activities
    print("Reading activities from MongoDB...")
    activities = spark.read.format("mongodb").load()

    # 3. Extract and Explode GPS points
    # GeoJSON is [longitude, latitude]
    print("Exploding GPS coordinates...")
    points = activities.select(
        col("userId"),
        explode(col("routeGeoJSON.coordinates")).alias("coord")
    ).select(
        col("userId"),
        col("coord")[1].alias("lat"),  # Latitude
        col("coord")[0].alias("lng")   # Longitude
    ).filter(
        col("lat").isNotNull() & col("lng").isNotNull()
    )

    # 4. H3 Hexagonal Mapping
    h3_res = 8
    # Define UDF for H3 conversion
    to_h3 = udf(lambda lat, lng: h3.latlng_to_cell(lat, lng, h3_res) if lat and lng else None, StringType())
    
    print("Mapping coordinates to H3 grid...")
    cells = points.withColumn("h3_index", to_h3(col("lat"), col("lng")))

    # 5. Aggregation and Privacy Filter
    print("Aggregating and applying k-anonymity filter...")
    agg = cells.groupBy("h3_index").agg(
        count("*").alias("point_count"),
        approx_count_distinct("userId").alias("user_count")
    ).filter(col("user_count") >= 3)  # k-anonymity threshold

    # Add center coordinates for frontend mapping
    get_center = udf(lambda h3_idx: h3.cell_to_latlng(h3_idx), "struct<lat:double,lng:double>")
    final_df = agg.withColumn("center", get_center(col("h3_index"))) \
        .select(
            col("h3_index"),
            col("point_count"),
            col("user_count"),
            col("center.lat").alias("center_lat"),
            col("center.lng").alias("center_lng")
        )

    # 6. Write to MongoDB
    print(f"Writing {final_df.count()} heatmap cells to MongoDB...")
    final_df.write.format("mongodb").mode("overwrite").save()
    
    print("Heatmap generation complete!")
    spark.stop()

if __name__ == "__main__":
    generate_heatmap()