<?xml version="1.0" encoding="UTF-8"?>
<sld:StyledLayerDescriptor xmlns="http://www.opengis.net/sld" xmlns:sld="http://www.opengis.net/sld" xmlns:gml="http://www.opengis.net/gml" xmlns:ogc="http://www.opengis.net/ogc" version="1.0.0">
  <sld:NamedLayer>
    <sld:Name>Speed based Styler 0-60kmh</sld:Name>
    <sld:UserStyle>
      <sld:FeatureTypeStyle>
<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>0.0</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>0.33</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#30123b</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>0.33</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>0.65</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#33184a</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>0.65</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>0.98</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#36215f</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>0.98</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>1.31</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#38276d</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>1.31</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>1.64</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#3b2f80</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>1.64</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>1.96</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#3d358b</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>1.96</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>2.29</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#3f3e9c</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>2.29</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>2.62</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4146ac</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>2.62</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>2.95</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#424bb5</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>2.95</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>3.27</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4454c3</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>3.27</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>3.6</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4559cb</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>3.6</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>3.93</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4661d6</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>3.93</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>4.25</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4669e0</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>4.25</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>4.58</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#476ee6</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>4.58</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>4.91</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4776ee</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>4.91</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>5.24</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#477bf2</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>5.24</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>5.56</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4682f8</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>5.56</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>5.89</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4687fb</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>5.89</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>6.22</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#448ffe</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>6.22</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>6.55</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4196ff</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>6.55</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>6.87</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#3e9bfe</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>6.87</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>7.2</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#3aa3fc</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>7.2</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>7.53</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#37a8fa</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>7.53</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>7.85</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#31aff5</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>7.85</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>8.18</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#2cb7f0</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>8.18</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>8.51</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#28bceb</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>8.51</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>8.84</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#23c3e4</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>8.84</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>9.16</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#20c7df</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>9.16</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>9.49</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#1ccdd8</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>9.49</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>9.82</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#1ad2d2</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>9.82</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>10.15</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#18d7ca</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>10.15</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>10.47</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#18ddc2</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>10.47</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>10.8</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#18e0bd</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>10.8</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>11.13</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#1ae4b6</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>11.13</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>11.45</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#1de7b2</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>11.45</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>11.78</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#22ebaa</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>11.78</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>12.11</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#2aefa1</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>12.11</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>12.44</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#2ff19b</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>12.44</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>12.76</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#38f491</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>12.76</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>13.09</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#3ff68a</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>13.09</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>13.42</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#4af880</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>13.42</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>13.75</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#55fa76</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>13.75</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>14.07</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#5dfc6f</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>14.07</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>14.4</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#69fd66</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>14.4</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>14.73</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#71fe5f</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>14.73</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>15.05</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#7dff56</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>15.05</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>15.38</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#84ff51</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>15.38</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>15.71</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#8fff49</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>15.71</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>16.04</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#99fe42</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>16.04</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>16.36</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#9ffd3f</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>16.36</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>16.69</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#a7fc3a</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>16.69</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>17.02</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#acfb38</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>17.02</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>17.35</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#b4f836</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>17.35</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>17.67</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#bcf534</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>17.67</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>18.0</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#c1f334</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>18.0</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>18.33</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#c8ef34</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>18.33</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>18.65</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#cdec34</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>18.65</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>18.98</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#d4e735</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>18.98</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>19.31</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#d9e436</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>19.31</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>19.64</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#dfdf37</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>19.64</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>19.96</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#e5d938</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>19.96</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>20.29</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#e9d539</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>20.29</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>20.62</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#eecf3a</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>20.62</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>20.95</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#f1cb3a</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>20.95</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>21.27</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#f5c53a</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>21.27</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>21.6</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#f8be39</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>21.6</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>21.93</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#faba39</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>21.93</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>22.25</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fcb336</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>22.25</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>22.58</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fdae35</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>22.58</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>22.91</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fea732</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>22.91</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>23.24</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fe9e2f</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>23.24</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>23.56</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fe992c</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>23.56</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>23.89</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fe9029</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>23.89</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>24.22</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fd8a26</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>24.22</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>24.55</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fb8122</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>24.55</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>24.87</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#fa7b1f</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>24.87</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>25.2</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#f8721c</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>25.2</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>25.53</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#f56918</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>25.53</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>25.85</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#f36315</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>25.85</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>26.18</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#f05b12</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>26.18</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>26.51</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#ed5510</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>26.51</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>26.84</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#ea4e0d</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>26.84</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>27.16</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#e5470b</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>27.16</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>27.49</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#e2430a</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>27.49</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>27.82</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#dd3d08</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>27.82</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>28.15</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#da3907</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>28.15</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>28.47</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#d43305</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>28.47</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>28.8</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#d02f05</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>28.8</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>29.13</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#ca2a04</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>29.13</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>29.45</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#c32503</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>29.45</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>29.78</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#be2102</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>29.78</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>30.11</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#b71d02</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>30.11</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>30.44</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#b21a01</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>30.44</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>30.76</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#a91601</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>30.76</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>31.09</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#a11201</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>31.09</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>31.42</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#9b0f01</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>31.42</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>31.75</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#920b01</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>31.75</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>32.07</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#8b0902</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>


<Rule>
   <Name>Bike</Name>
   <ogc:Filter>
      <ogc:And>
         <ogc:PropertyIsGreaterThanOrEqualTo>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>32.07</ogc:Literal>
         </ogc:PropertyIsGreaterThanOrEqualTo>
         <ogc:PropertyIsLessThan>
            <ogc:PropertyName>speed</ogc:PropertyName>
            <ogc:Literal>32.4</ogc:Literal>
         </ogc:PropertyIsLessThan>
      </ogc:And>
   </ogc:Filter>
   <PointSymbolizer>
      <Graphic>
         <Mark>
            <WellKnownName>circle</WellKnownName>
            <Fill>
               <CssParameter name="fill">#810602</CssParameter>
            </Fill>
         </Mark>
         <Size>6</Size>
      </Graphic>
   </PointSymbolizer>
</Rule>

      </sld:FeatureTypeStyle>
    </sld:UserStyle>
  </sld:NamedLayer>
</sld:StyledLayerDescriptor>
